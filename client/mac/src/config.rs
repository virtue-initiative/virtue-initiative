use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use virtue_core::api::HttpApiClient;
use virtue_core::{Config, CoreResult, Reply, Request, SavedState, ServiceStatus};

use crate::report::MacReport;

const DEFAULT_BASE_API_URL: &str = virtue_core::DEFAULT_API_BASE_URL;

#[derive(Clone, Debug)]
pub struct ClientPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub state_dir: PathBuf,
    pub launch_agents_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub launch_agent_file: PathBuf,
}

impl ClientPaths {
    pub fn discover() -> Result<Self> {
        let config_root = dirs::config_dir().context("failed to resolve config directory")?;
        let data_root = dirs::data_dir().context("failed to resolve data directory")?;
        let home = dirs::home_dir().context("failed to resolve home directory")?;

        let config_dir = config_root.join("virtue");
        let data_dir = data_root.join("virtue");
        let state_dir = data_dir.join("state");
        let launch_agents_dir = home.join("Library").join("LaunchAgents");
        let logs_dir = home.join("Library").join("Logs");

        Ok(Self {
            state_dir,
            launch_agent_file: launch_agents_dir.join("org.virtueinitiative.virtue.daemon.plist"),
            config_dir,
            data_dir,
            launch_agents_dir,
            logs_dir,
        })
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        fs::create_dir_all(&self.config_dir)
            .with_context(|| format!("failed to create {}", self.config_dir.display()))?;
        fs::create_dir_all(&self.data_dir)
            .with_context(|| format!("failed to create {}", self.data_dir.display()))?;
        fs::create_dir_all(&self.state_dir)
            .with_context(|| format!("failed to create {}", self.state_dir.display()))?;
        fs::create_dir_all(&self.launch_agents_dir)
            .with_context(|| format!("failed to create {}", self.launch_agents_dir.display()))?;
        fs::create_dir_all(&self.logs_dir)
            .with_context(|| format!("failed to create {}", self.logs_dir.display()))?;
        Ok(())
    }
}

/// Default device name used at registration: the system hostname, or
/// `"mac-device"` if it can't be resolved.
pub fn default_device_name() -> String {
    hostname::get()
        .ok()
        .and_then(|value| value.into_string().ok())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "mac-device".to_string())
}

pub fn build_core_config(paths: &ClientPaths) -> Config {
    Config::new(
        DEFAULT_BASE_API_URL,
        default_device_name(),
        "macos",
        paths.state_dir.clone(),
        Duration::from_secs(virtue_core::default_capture_interval_seconds()),
        Duration::from_secs(virtue_core::default_batch_window_seconds()),
    )
}

/// Sends `request` to the daemon, or answers it from the saved state when
/// the daemon is not running (CORE-030).
pub fn request(paths: &ClientPaths, request: Request) -> Reply {
    let sock = paths.state_dir.join("daemon.sock");
    virtue_core::ipc::request(&sock, request, || saved_state(paths))
}

fn saved_state(paths: &ClientPaths) -> CoreResult<SavedState<HttpApiClient>> {
    let config = build_core_config(paths);
    let api = HttpApiClient::new(&config)?;
    Ok(SavedState {
        config,
        state_path: paths.state_dir.join("event_state.json"),
        api,
        report: Arc::new(MacReport::new(paths)),
    })
}

/// The current service status: live from the daemon when it's reachable, or
/// computed from its saved state otherwise (CORE-010), since the daemon not
/// running is not the same as the user being logged out.
pub fn load_service_status(paths: &ClientPaths) -> Result<ServiceStatus> {
    match request(paths, Request::Status) {
        Reply::Status { status } => Ok(*status),
        Reply::Error(error) => Err(anyhow!(error.message)),
        other => Err(anyhow!("unexpected reply to status: {other:?}")),
    }
}
