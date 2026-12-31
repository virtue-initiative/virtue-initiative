use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::api::ApiTransport;
use crate::daemon::DaemonState;
use crate::error::CoreResult;
use crate::module::screenshot;
use crate::module::sign_out::{self, UnsentSignOut};
use crate::module::upload::POST_LOGIN_PROOF_BATCH_COUNT;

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

/// Logs in. The new device is registered first, so that a failed login
/// changes nothing (CORE-008). Then ends any existing session, which leaves it
/// among the unsent sign-outs (CORE-039), and starts the new one from a fresh
/// state. Returns the new device id.
#[allow(clippy::too_many_arguments)]
pub fn login<A: ApiTransport>(
    state: &mut DaemonState,
    api: &A,
    device_name: &str,
    platform_name: &str,
    email: &str,
    password: &str,
    device_name_override: Option<&str>,
    server: Option<&str>,
    app_transaction_id: Option<&str>,
    remembered: Option<&RememberedDevice>,
) -> CoreResult<String> {
    let resolved_name = device_name_override
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(device_name);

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
        email,
        password,
        resolved_name,
        platform_name,
        app_transaction_id,
        device_id,
    )?;
    registered.credentials.server = server;

    logout(state);
    // CORE-039: signing back in as the same device ended its old session on
    // the server, so what that session queued goes out with the new one.
    let events = sign_out::take_events_of(&mut state.unsent_sign_outs, &registered.credentials);

    let device_id = registered.credentials.device_id.clone();
    state.auth.device_credentials = Some(registered.credentials.clone());
    // Kept so every platform's status page can name the signed-in
    // account without stashing the email separately (CORE-010).
    state.auth.account_email = Some(email.trim().to_string());
    state.auth.remembered_server = typed_server;
    state.upload.post_login_proof_batches_remaining = POST_LOGIN_PROOF_BATCH_COUNT;
    state.upload.device_credentials = Some(registered.credentials);
    state.upload.settings = Some(registered.settings);
    state.upload.pending_batch_events = events;
    screenshot::enable(&mut state.screenshot);
    Ok(device_id)
}

/// Logs out: keeps what the server still has to be sent (CORE-039) and resets
/// the rest, which also disables screenshot capture (CORE-009).
pub fn logout(state: &mut DaemonState) {
    if let Some(credentials) = state.auth.device_credentials.take() {
        let events = std::mem::take(&mut state.upload.pending_batch_events);
        state
            .unsent_sign_outs
            .push(UnsentSignOut::new(credentials, events));
    }
    reset(state);
}

/// Resets the whole state but the remembered server and the unsent sign-outs
/// (CORE-009).
pub fn reset(state: &mut DaemonState) {
    let remembered_server = state.auth.remembered_server.take();
    let unsent_sign_outs = std::mem::take(&mut state.unsent_sign_outs);
    *state = DaemonState::initial();
    state.auth.remembered_server = remembered_server;
    state.unsent_sign_outs = unsent_sign_outs;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockApiClient;

    fn login_as(state: &mut DaemonState, api: &MockApiClient, email: &str) -> CoreResult<String> {
        login(
            state, api, "d", "p", email, "secret", None, None, None, None,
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
    fn login_uses_device_name_override_when_present() {
        let mut state = DaemonState::default();
        let api = MockApiClient::new();
        let _ = login(
            &mut state,
            &api,
            "test-device",
            "p",
            "alice@example.org",
            "secret",
            Some("  My Laptop  "),
            None,
            None,
            None,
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
            "alice@example.org",
            "secret",
            None,
            None,
            Some("2000000123456789"),
            None,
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
            "alice@example.org",
            "secret",
            None,
            Some("virtue.example.org"),
            None,
            None,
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
            "bob@example.org",
            "secret",
            None,
            Some("nowhere.example.org"),
            None,
            None,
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
}
