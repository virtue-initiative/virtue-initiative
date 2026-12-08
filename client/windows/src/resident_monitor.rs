use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::thread;

use anyhow::Result;
use serde::Serialize;
use virtue_core::api::HttpApiClient;
use virtue_core::{Daemon, ErrorCode, Reply, Request, SavedState};

use crate::capture::WindowsPlatformHooks;
use crate::config::{ClientPaths, build_core_config};
use crate::report::WindowsReport;
use crate::session;

type WindowsDaemon = Daemon<WindowsPlatformHooks, HttpApiClient>;

/// The Windows-only facts the app shows beside the core's status
/// (CLIENT-015): whether the in-process monitor is running, and why it could
/// not start.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    /// `stopped`, `running`, `signed_out` or `error`.
    pub state: String,
    pub last_error: Option<String>,
}

/// A running daemon plus the OS thread its `run_forever` loop occupies.
/// `daemon` is shared so `request` and the stop functions below can call
/// its public methods directly.
struct MonitorWorker {
    daemon: Arc<WindowsDaemon>,
    handle: thread::JoinHandle<()>,
}

#[derive(Default)]
struct MonitorState {
    worker: Option<MonitorWorker>,
    /// Why the last start failed, cleared by the next start or stop.
    start_error: Option<String>,
}

#[derive(Default)]
struct MonitorController {
    state: Mutex<MonitorState>,
}

static CONTROLLER: OnceLock<MonitorController> = OnceLock::new();

fn controller() -> &'static MonitorController {
    CONTROLLER.get_or_init(MonitorController::default)
}

fn current_daemon() -> Option<Arc<WindowsDaemon>> {
    controller()
        .state
        .lock()
        .expect("monitor controller lock")
        .worker
        .as_ref()
        .map(|w| Arc::clone(&w.daemon))
}

pub fn start_monitoring() -> Result<()> {
    let paths = ClientPaths::discover()?;
    paths.ensure_dirs()?;
    let controller = controller();

    let mut state = controller.state.lock().expect("monitor controller lock");
    if let Some(worker) = state.worker.as_ref()
        && !worker.handle.is_finished()
    {
        return Ok(());
    }
    if let Some(worker) = state.worker.take() {
        let _ = worker.handle.join();
    }
    state.start_error = None;

    let config = build_core_config(&paths);
    let state_path = paths.state_dir.join("event_state.json");
    let daemon = (|| -> Result<Arc<WindowsDaemon>> {
        let api = HttpApiClient::new(&config)?;
        let daemon = Daemon::new(config, WindowsPlatformHooks::new(), api, state_path)?;
        Ok(Arc::new(
            daemon.with_report_hooks(Arc::new(WindowsReport::new(&paths))),
        ))
    })();

    let daemon = match daemon {
        Ok(daemon) => daemon,
        Err(err) => {
            state.start_error = Some(format!("{err:#}"));
            return Ok(());
        }
    };

    let loop_daemon = Arc::clone(&daemon);
    let handle = thread::spawn(move || loop_daemon.run_forever());

    state.worker = Some(MonitorWorker { daemon, handle });
    Ok(())
}

pub fn stop_monitoring() -> Result<()> {
    let worker = {
        let mut state = controller().state.lock().expect("monitor controller lock");
        state.start_error = None;
        state.worker.take()
    };

    if let Some(worker) = worker {
        worker.daemon.request_stop();
        let _ = worker.handle.join();
    }
    Ok(())
}

pub fn stop_monitoring_from_tray_exit() -> Result<()> {
    if let Some(daemon) = current_daemon() {
        daemon.note_user_stop("tray_stop_monitoring");
    }
    stop_monitoring()
}

pub fn stop_monitoring_for_os_session_end() -> Result<()> {
    // `Daemon::run_forever` performs its own best-effort final flush when
    // `request_stop` (called by `stop_monitoring` below) makes it return —
    // the replacement for the old explicit `ProcessStopped` signal.
    stop_monitoring()
}

pub fn monitor_info() -> MonitorInfo {
    let (daemon, start_error) = {
        let state = controller().state.lock().expect("monitor controller lock");
        (
            state.worker.as_ref().map(|w| Arc::clone(&w.daemon)),
            state.start_error.clone(),
        )
    };
    let state = match (&daemon, &start_error) {
        (Some(daemon), _) if daemon.status().is_authenticated => "running",
        (Some(_), _) => "signed_out",
        (None, Some(_)) => "error",
        (None, None) => "stopped",
    };
    MonitorInfo {
        state: state.to_string(),
        last_error: start_error,
    }
}

/// Answers one CORE-030 request: through the running monitor, or from the
/// saved state when it is not running, where anything that needs the
/// monitor fails with "monitoring is not running" (CLIENT-015).
pub fn request(request: Request) -> Reply {
    let Some(daemon) = current_daemon() else {
        let reply = match saved_state() {
            Ok(saved) => saved.handle(request),
            Err(err) => Reply::error(ErrorCode::Failed, format!("{err:#}")),
        };
        return match reply {
            Reply::Error(error) if error.code == ErrorCode::NotRunning => {
                Reply::error(ErrorCode::NotRunning, "monitoring is not running")
            }
            other => other,
        };
    };
    match request {
        Request::Login {
            email,
            password,
            device_name,
            server,
        } => session::login(
            &daemon,
            &email,
            &password,
            device_name.as_deref(),
            server.as_deref(),
        ),
        other => daemon.handle(other),
    }
}

fn saved_state() -> Result<SavedState<HttpApiClient>> {
    let paths = ClientPaths::discover()?;
    let config = build_core_config(&paths);
    let api = HttpApiClient::new(&config)?;
    Ok(SavedState {
        config,
        state_path: paths.state_dir.join("event_state.json"),
        api,
        report: Arc::new(WindowsReport::new(&paths)),
    })
}
