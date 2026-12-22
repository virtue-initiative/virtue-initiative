use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::api::{ApiTransport, DeviceLink, SignIn};
use crate::daemon::DaemonState;
use crate::error::CoreResult;
use crate::module::screenshot;
use crate::module::upload::{self, POST_LOGIN_PROOF_BATCH_COUNT, UploadState};

/// The device id this install last signed in as, and the server it belongs to
/// (CORE-035). Kept in its own file beside the state file so a logout and an
/// unreadable state file both leave it alone. It is not a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RememberedDevice {
    pub device_id: String,
    /// The API base URL the id belongs to, or `None` for the build's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_base_url: Option<String>,
}

/// Where the remembered device lives for a given state file.
pub fn remembered_device_path(state_path: &Path) -> PathBuf {
    state_path.with_extension("device")
}

/// A missing or unparseable file reads as nothing remembered.
pub fn read_remembered_device(state_path: &Path) -> Option<RememberedDevice> {
    let bytes = std::fs::read(remembered_device_path(state_path)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Best-effort: a failure is logged and never fails the login.
pub fn write_remembered_device(state_path: &Path, device: &RememberedDevice) {
    let path = remembered_device_path(state_path);
    let tmp = path.with_extension("device.tmp");
    let result = serde_json::to_vec(device)
        .map_err(std::io::Error::other)
        .and_then(|bytes| std::fs::write(&tmp, bytes))
        .and_then(|()| std::fs::rename(&tmp, &path));
    if let Err(err) = result {
        let _ = std::fs::remove_file(&tmp);
        tracing::warn!(path = %path.display(), error = %err, "could not remember the device id");
    }
}

/// The name a device registers with: the one the user chose, or the
/// platform's default when that is absent or blank (CORE-008).
pub fn resolve_name<'a>(default: &'a str, chosen: Option<&'a str>) -> &'a str {
    chosen
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(default)
}

/// Asks for a link that signs this device in once the user approves it in a
/// browser (CORE-036). Changes no state: the app keeps the link's
/// `device_code` and logs in with it.
pub fn start_link<A: ApiTransport + ?Sized>(
    api: &A,
    device_name: &str,
    platform_name: &str,
    device_name_override: Option<&str>,
    server: Option<&str>,
) -> CoreResult<DeviceLink> {
    let server = server
        .map(|address| api.resolve_server(address))
        .transpose()?;
    api.start_device_link(
        server.as_ref().map(|s| s.api_base_url.as_str()),
        resolve_name(device_name, device_name_override),
        platform_name,
    )
}

/// Logs in, with a password (CORE-008) or an approved link (CORE-036). The new device is registered first, so that a failed login
/// changes nothing (CORE-008). Then tries once to deliver the pending batch
/// and logs out of any existing session (a login while another session is
/// still active would otherwise leave the old device row active on the server
/// forever), and starts the new session from a fresh state. Returns the new
/// device id.
#[allow(clippy::too_many_arguments)]
pub fn login<A: ApiTransport>(
    state: &mut DaemonState,
    api: &A,
    device_name: &str,
    platform_name: &str,
    sign_in: &SignIn,
    device_name_override: Option<&str>,
    server: Option<&str>,
    app_transaction_id: Option<&str>,
    remembered: Option<&RememberedDevice>,
    now_ms: i64,
) -> CoreResult<String> {
    let resolved_name = resolve_name(device_name, device_name_override);
    let typed_server = server.map(|address| address.trim().to_string());
    // CORE-028: a chosen server is checked before anything is sent to it.
    let server = server
        .map(|address| api.resolve_server(address))
        .transpose()?;
    let api_base_url = server.as_ref().map(|s| s.api_base_url.as_str());
    // CORE-035: the remembered id is only sent to the server it belongs to.
    let device_id = remembered
        .filter(|r| r.api_base_url.as_deref() == api_base_url)
        .map(|r| r.device_id.as_str());
    let mut registered = api.register_device(
        api_base_url,
        sign_in,
        resolved_name,
        platform_name,
        app_transaction_id,
        device_id,
    )?;
    registered.credentials.server = server;

    flush_pending_batch(&mut state.upload, api, now_ms);
    logout(state, api);

    let device_id = registered.credentials.device_id.clone();
    state.auth.device_credentials = Some(registered.credentials.clone());
    // Kept so every platform's status page can name the signed-in
    // account without stashing the email separately (CORE-010).
    state.auth.account_email = match sign_in {
        SignIn::Password { email, .. } => Some(email.trim().to_string()),
        SignIn::Link { .. } => registered.email,
    };
    state.auth.remembered_server = typed_server;
    state.upload.post_login_proof_batches_remaining = POST_LOGIN_PROOF_BATCH_COUNT;
    state.upload.device_credentials = Some(registered.credentials);
    state.upload.settings = Some(registered.settings);
    screenshot::enable(&mut state.screenshot);
    Ok(device_id)
}

/// One attempt at the batch queued under a session about to end. Its outcome
/// is not committed, because the logout that follows resets the upload state.
fn flush_pending_batch<A: ApiTransport>(upload: &mut UploadState, api: &A, now_ms: i64) {
    upload::request_immediate_flush(upload, now_ms);
    // The interval is ignored, because the flush requested above makes the batch urgent.
    if let Some(plan) = upload::plan_batch(upload, now_ms, 0, true) {
        upload::execute_batch(plan, api);
    }
}

/// Logs out (best-effort server-side revoke) and resets the whole state but the
/// remembered server, which also disables screenshot capture (CORE-009).
pub fn logout<A: ApiTransport>(state: &mut DaemonState, api: &A) {
    if let Some(creds) = &state.auth.device_credentials {
        let _ = api.logout(creds.api_base_url(), &creds.refresh_token);
    }
    let remembered_server = state.auth.remembered_server.take();
    *state = DaemonState::initial();
    state.auth.remembered_server = remembered_server;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockApiClient;

    fn password(email: &str) -> SignIn {
        SignIn::Password {
            email: email.into(),
            password: "secret".into(),
        }
    }

    fn login_as(state: &mut DaemonState, api: &MockApiClient, email: &str) -> CoreResult<String> {
        login(
            state,
            api,
            "d",
            "p",
            &password(email),
            None,
            None,
            None,
            None,
            1_000,
        )
    }

    // CORE-008: login.
    #[test]
    fn login_success_sets_state_and_enables_screenshots() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();

        let result = login_as(&mut state, &api, "alice@example.org");
        assert!(result.is_ok());
        assert!(
            api.state().logout_calls.is_empty(),
            "first login has nothing to revoke"
        );
        assert!(state.auth.device_credentials.is_some());
        assert!(state.upload.device_credentials.is_some());
        assert!(state.upload.settings.is_some());
        assert_eq!(
            state.auth.account_email.as_deref(),
            Some("alice@example.org")
        );
        assert!(state.screenshot.enabled);
    }

    // CORE-008: login.
    #[test]
    fn login_while_authenticated_revokes_previous_session() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();

        let _ = login_as(&mut state, &api, "alice@example.org");
        let result = login_as(&mut state, &api, "bob@example.org");
        assert!(result.is_ok());
        assert_eq!(api.state().logout_calls.len(), 1);
    }

    // CORE-008: login.
    #[test]
    fn login_uses_device_name_override_when_present() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let _ = login(
            &mut state,
            &api,
            "test-device",
            "p",
            &password("alice@example.org"),
            Some("  My Laptop  "),
            None,
            None,
            None,
            1_000,
        );
        assert_eq!(api.state().register_device_calls[0].name, "My Laptop");
    }

    // CORE-008: login.
    #[test]
    fn login_registers_app_transaction_id_when_present() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let _ = login(
            &mut state,
            &api,
            "d",
            "p",
            &password("alice@example.org"),
            None,
            None,
            Some("2000000123456789"),
            None,
            1_000,
        );
        assert_eq!(
            api.state().register_device_calls[0]
                .app_transaction_id
                .as_deref(),
            Some("2000000123456789")
        );
    }

    // CORE-008: login.
    #[test]
    fn login_failure_leaves_state_logged_out() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        api.program_register_device(Err(crate::error::CoreError::InvalidState("bad creds")));
        let result = login_as(&mut state, &api, "alice@example.org");
        assert!(result.is_err());
        assert!(state.auth.device_credentials.is_none());
        assert!(!state.screenshot.enabled);
    }

    // CORE-009: logout.
    #[test]
    fn logout_without_session_does_not_call_the_server() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        logout(&mut state, &api);
        assert!(api.state().logout_calls.is_empty());
    }

    // CORE-009: logout.
    #[test]
    fn logout_with_session_revokes_and_disables_screenshots() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let _ = login_as(&mut state, &api, "alice@example.org");
        logout(&mut state, &api);
        assert_eq!(api.state().logout_calls.len(), 1);
        assert!(!state.screenshot.enabled);
        assert!(state.upload.device_credentials.is_none());
        assert!(state.auth.account_email.is_none());
    }

    // CORE-008, CORE-028: a chosen server is resolved, used to register and
    // kept with the session.
    #[test]
    fn login_to_a_chosen_server_registers_there_and_keeps_it() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let server = crate::model::ChosenServer {
            api_base_url: "https://virtue.example.org/api".into(),
            web_app_url: Some("https://virtue.example.org".into()),
        };
        api.program_resolve_server(Ok(server.clone()));
        login(
            &mut state,
            &api,
            "d",
            "p",
            &password("alice@example.org"),
            None,
            Some("virtue.example.org"),
            None,
            None,
            1_000,
        )
        .unwrap();
        assert_eq!(api.state().resolve_server_calls, vec!["virtue.example.org"]);
        assert_eq!(
            api.state().api_base_urls,
            vec![("register_device", Some(server.api_base_url.clone()))]
        );
        let creds = state.upload.device_credentials.as_ref().unwrap();
        assert_eq!(creds.server.as_ref(), Some(&server));
        assert_eq!(
            state
                .auth
                .device_credentials
                .as_ref()
                .unwrap()
                .server
                .as_ref(),
            Some(&server)
        );
    }

    // CORE-008, CORE-028: a server that does not resolve fails the login and
    // nothing is sent anywhere.
    #[test]
    fn login_to_a_server_that_does_not_resolve_changes_nothing() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let _ = login_as(&mut state, &api, "alice@example.org");
        api.program_resolve_server(Err(crate::error::CoreError::with_message(
            crate::error::ErrorCode::ServerNotFound,
            "No Virtue server found at https://nowhere.example.org.",
        )));
        let result = login(
            &mut state,
            &api,
            "d",
            "p",
            &password("bob@example.org"),
            None,
            Some("nowhere.example.org"),
            None,
            None,
            2_000,
        );
        assert_eq!(
            result.unwrap_err().to_string(),
            "No Virtue server found at https://nowhere.example.org."
        );
        assert_eq!(api.state().register_device_calls.len(), 1);
        assert!(api.state().logout_calls.is_empty());
        assert_eq!(
            state.auth.account_email.as_deref(),
            Some("alice@example.org")
        );
    }

    // CORE-009, CORE-028: logout revokes on the session's own server and
    // returns the device to the default server.
    #[test]
    fn logout_revokes_on_the_chosen_server_and_forgets_it() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        login(
            &mut state,
            &api,
            "d",
            "p",
            &password("alice@example.org"),
            None,
            Some("https://virtue.example.org"),
            None,
            None,
            1_000,
        )
        .unwrap();
        logout(&mut state, &api);
        assert_eq!(
            api.state().api_base_urls.last(),
            Some(&("logout", Some("https://virtue.example.org".to_string())))
        );
        assert!(state.auth.device_credentials.is_none());
        assert!(state.upload.device_credentials.is_none());
    }
}
