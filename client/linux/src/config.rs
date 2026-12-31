use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use virtue_core::text;

use anyhow::{Context, Result, anyhow};
use virtue_core::api::HttpApiClient;
use virtue_core::{Config, CoreResult, ErrorCode, Reply, Request, SavedState, ServiceStatus};

use crate::LinuxReport;

const DEFAULT_BASE_API_URL: &str = virtue_core::DEFAULT_API_BASE_URL;

/// Set at build time by passing `VIRTUE_INSTANCE=<name>` to cargo. Controls
/// which XDG subdirectory and systemd service name this binary uses.
pub const INSTANCE: Option<&str> = option_env!("VIRTUE_INSTANCE");

#[derive(Clone, Debug)]
pub struct ClientPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub state_dir: PathBuf,
}

impl ClientPaths {
    pub fn discover() -> Result<Self> {
        let config_root = xdg_base_dir("XDG_CONFIG_HOME", ".config")
            .context("failed to resolve config directory")?;
        let state_root = xdg_base_dir("XDG_STATE_HOME", ".local/state")
            .context("failed to resolve state directory")?;
        Ok(Self::from_roots(config_root, state_root, INSTANCE))
    }

    fn from_roots(config_root: PathBuf, state_root: PathBuf, instance: Option<&str>) -> Self {
        let dir_name = match instance {
            Some(n) if !n.is_empty() => format!("virtue-{n}"),
            _ => "virtue".to_string(),
        };
        let config_dir = config_root.join(&dir_name);
        let data_dir = state_root.join(&dir_name);
        Self {
            state_dir: data_dir.clone(),
            config_dir,
            data_dir,
        }
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        fs::create_dir_all(&self.config_dir)
            .with_context(|| format!("failed to create {}", self.config_dir.display()))?;
        fs::create_dir_all(&self.data_dir)
            .with_context(|| format!("failed to create {}", self.data_dir.display()))?;
        fs::create_dir_all(&self.state_dir)
            .with_context(|| format!("failed to create {}", self.state_dir.display()))?;
        Ok(())
    }
}

/// Default device name used at registration: the system hostname, or
/// `"linux-device"` if it can't be resolved.
pub fn default_device_name() -> String {
    hostname::get()
        .ok()
        .and_then(|value| value.into_string().ok())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "linux-device".to_string())
}

pub fn build_core_config(paths: &ClientPaths) -> Config {
    Config::new(
        DEFAULT_BASE_API_URL,
        default_device_name(),
        "linux",
        paths.state_dir.clone(),
        Duration::from_secs(virtue_core::default_capture_interval_seconds()),
        Duration::from_secs(virtue_core::default_batch_window_seconds()),
    )
}

/// Sends `request` to the daemon, or answers it from the saved state when
/// the daemon is not running (CORE-030).
pub fn request(paths: &ClientPaths, request: Request) -> Reply {
    virtue_core::ipc::request(&paths.state_dir.join("daemon.sock"), request, || {
        saved_state(paths)
    })
}

fn saved_state(paths: &ClientPaths) -> CoreResult<SavedState<HttpApiClient>> {
    let config = build_core_config(paths);
    Ok(SavedState {
        api: Box::new(HttpApiClient::new),
        state_path: paths.state_dir.join("event_state.json"),
        config,
        report: Arc::new(LinuxReport),
    })
}

/// What `virtue daemon stop` calls its request in `reply_or_error`.
pub const STOP_REQUEST: &str = "record stop intent";

/// `reply`, or the error it carries, whose message is shown as it is
/// (CLIENT-004, CLIENT-015). `what` names the request in the log line that
/// records the error's code and details (CLIENT-017).
pub fn reply_or_error(reply: Reply, what: &'static str) -> Result<Reply> {
    let Reply::Error(error) = reply else {
        return Ok(reply);
    };
    tracing::warn!(
        code = %error.code,
        details = error.details.as_deref().unwrap_or(""),
        "{what} failed"
    );
    if error.is(ErrorCode::NotRunning) {
        // CLIENT-004: restarting Virtue is not how Linux starts the service,
        // so keep the core's first sentence and say the command instead.
        // Stopping a stopped daemon needs no start hint.
        let first = error
            .message
            .split_once(". ")
            .map_or(error.message.as_str(), |(first, _)| first);
        let first = first.trim_end_matches('.');
        if what == STOP_REQUEST {
            return Err(anyhow!("{first}."));
        }
        return Err(anyhow!(text::linux_not_running_start(first)));
    }
    Err(anyhow!(error.message))
}

/// The current service status: live from the daemon when it's running, or
/// computed from its saved state otherwise (e.g. the systemd service is
/// stopped), since the daemon not running is not the same as the user being
/// logged out. See CORE-010 and CORE-030.
pub fn load_service_status(paths: &ClientPaths) -> Result<ServiceStatus> {
    match reply_or_error(request(paths, Request::Status), "failed to read status")? {
        Reply::Status { status } => Ok(*status),
        other => Err(anyhow!("unexpected reply to status: {other:?}")),
    }
}

fn xdg_base_dir(env_name: &str, fallback_suffix: &str) -> Result<PathBuf> {
    if let Some(value) = std::env::var_os(env_name).filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(value));
    }

    let home = dirs::home_dir().context("failed to resolve home directory")?;
    Ok(home.join(fallback_suffix))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use virtue_core::{AuthState, DeviceCredentials};

    use virtue_core::{ErrorCode, ErrorReply, Reply};

    use super::{ClientPaths, STOP_REQUEST, load_service_status, reply_or_error};

    fn error_text(code: &str, message: &str, details: Option<&str>) -> String {
        let reply = Reply::Error(ErrorReply {
            code: code.to_string(),
            message: message.to_string(),
            details: details.map(str::to_string),
        });
        // `main` prints errors with `{:#}`, which would show any context too.
        format!("{:#}", reply_or_error(reply, "login").unwrap_err())
    }

    // CLIENT-004, CLIENT-015: a failure shows the core's message as it is,
    // with nothing added and nothing from the details.
    #[test]
    fn a_failure_shows_the_cores_message_as_it_is() {
        assert_eq!(
            error_text(
                "invalid_credentials",
                "Wrong email or password.",
                Some("{\"attempts_left\":4}")
            ),
            "Wrong email or password."
        );
        let offline = ErrorCode::CannotReachServer.message();
        assert_eq!(
            error_text("cannot_reach_server", offline, Some("io: refused")),
            offline
        );
    }

    // CLIENT-004: with the daemon stopped, only the first sentence of the
    // core's `not_running` message is kept, then how to start it on Linux.
    #[test]
    fn a_stopped_daemon_shows_one_sentence_and_the_start_command() {
        let text = error_text("not_running", ErrorCode::NotRunning.message(), None);
        assert_eq!(
            text,
            "Virtue's background service isn't running. Run `virtue daemon start` to start it."
        );
    }

    // CLIENT-004: `virtue daemon stop` on a stopped daemon gets no start hint.
    #[test]
    fn stopping_a_stopped_daemon_has_no_start_hint() {
        let reply = Reply::error(ErrorCode::NotRunning, ErrorCode::NotRunning.message());
        let text = format!("{:#}", reply_or_error(reply, STOP_REQUEST).unwrap_err());
        assert_eq!(text, "Virtue's background service isn't running.");
    }

    // CLIENT-002: the state directory is `virtue` under the state root.
    #[test]
    fn state_dir_is_under_state_root() {
        let paths =
            ClientPaths::from_roots(PathBuf::from("/tmp/cfg"), PathBuf::from("/tmp/state"), None);
        assert_eq!(paths.state_dir, PathBuf::from("/tmp/state/virtue"));
        assert_eq!(paths.data_dir, PathBuf::from("/tmp/state/virtue"));
    }

    // CLIENT-002: the config directory is `virtue` under the config root.
    #[test]
    fn config_dir_is_under_config_root() {
        let paths = ClientPaths::from_roots(
            PathBuf::from("/home/user/.config"),
            PathBuf::from("/home/user/.local/state"),
            None,
        );
        assert_eq!(paths.config_dir, PathBuf::from("/home/user/.config/virtue"));
    }

    // CLIENT-002: default paths are ~/.local/state/virtue and ~/.config/virtue.
    #[test]
    fn fallback_paths_follow_xdg_spec_conventions() {
        let home = PathBuf::from("/home/testuser");
        let paths = ClientPaths::from_roots(home.join(".config"), home.join(".local/state"), None);
        assert_eq!(
            paths.state_dir,
            PathBuf::from("/home/testuser/.local/state/virtue")
        );
        assert_eq!(
            paths.config_dir,
            PathBuf::from("/home/testuser/.config/virtue")
        );
    }

    // CLIENT-002: an instance build uses `virtue-<name>` for both directories.
    #[test]
    fn instance_name_is_appended_to_dir_name() {
        let paths = ClientPaths::from_roots(
            PathBuf::from("/home/user/.config"),
            PathBuf::from("/home/user/.local/state"),
            Some("dev"),
        );
        assert_eq!(
            paths.config_dir,
            PathBuf::from("/home/user/.config/virtue-dev")
        );
        assert_eq!(
            paths.state_dir,
            PathBuf::from("/home/user/.local/state/virtue-dev")
        );
    }

    // CLIENT-002: an empty instance name behaves as no instance.
    #[test]
    fn empty_instance_falls_back_to_default_dir_name() {
        let paths = ClientPaths::from_roots(
            PathBuf::from("/home/user/.config"),
            PathBuf::from("/home/user/.local/state"),
            Some(""),
        );
        assert_eq!(paths.config_dir, PathBuf::from("/home/user/.config/virtue"));
    }

    /// A fresh, unique scratch `ClientPaths` per test, pointed at a state
    /// dir with no `daemon.sock` in it — `load_service_status` can never
    /// reach a live daemon here, so it always exercises the disk fallback.
    fn scratch_paths(test_name: &str) -> ClientPaths {
        let dir = std::env::temp_dir().join(format!(
            "virtue-linux-config-test-{test_name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create scratch state dir");
        ClientPaths {
            config_dir: dir.clone(),
            data_dir: dir.clone(),
            state_dir: dir,
        }
    }

    // CLIENT-015: with no daemon socket and no state file, status reads signed out and not running.
    #[test]
    fn status_defaults_to_logged_out_when_daemon_is_unreachable_and_never_ran() {
        let paths = scratch_paths("missing-file");
        let status = load_service_status(&paths).unwrap();
        assert!(!status.is_authenticated);
        assert!(!status.is_running);
    }

    // CLIENT-015: with the daemon stopped, status is computed from event_state.json and still reads signed in.
    #[test]
    fn status_reflects_credentials_persisted_by_the_daemon_even_when_it_is_stopped() {
        let paths = scratch_paths("with-credentials");
        let persisted_auth = AuthState {
            device_credentials: Some(DeviceCredentials {
                device_id: "dev-123".to_string(),
                refresh_token: "refresh-abc".to_string(),
                server: None,
            }),
            account_email: Some("alice@example.org".to_string()),
            remembered_server: None,
        };
        let event_state = serde_json::json!({ "auth": persisted_auth });
        std::fs::write(
            paths.state_dir.join("event_state.json"),
            serde_json::to_vec(&event_state).unwrap(),
        )
        .unwrap();

        let status = load_service_status(&paths).unwrap();
        assert!(status.is_authenticated);
        assert!(!status.is_running);
        assert_eq!(status.device_id.as_deref(), Some("dev-123"));
        assert_eq!(status.account_email.as_deref(), Some("alice@example.org"));
        // The advanced fields come from the compile-time config, so they are
        // populated even on the daemon-stopped path.
        assert!(!status.api_base_url.is_empty());
        assert!(status.capture_interval_seconds > 0);
    }
}
