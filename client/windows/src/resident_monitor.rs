use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::thread;

use anyhow::Result;
use serde::Serialize;
use virtue_core::api::HttpApiClient;
use virtue_core::{Daemon, ErrorCode, Reply, Request, SavedState, ServiceStatus, StatusHeadline};

use crate::capture::WindowsPlatformHooks;
use crate::config::{ClientPaths, build_core_config};
use crate::report::WindowsReport;

type WindowsDaemon = Daemon<WindowsPlatformHooks, HttpApiClient>;

/// The Windows-only facts the app shows beside the core's status
/// (CLIENT-015): whether the in-process monitor is running, and why it could
/// not start.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    /// `stopped`, `running`, `paused` (CORE-033), `signed_out` or `error`.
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

/// Records the user stop, then stops the loop. A stop that could not be
/// recorded fails with the core's message before anything stops, so
/// monitoring keeps running (CLIENT-011). Already paused or signed out, there
/// is nothing to record.
pub fn stop_monitoring_from_tray_exit() -> Result<()> {
    if let Some(daemon) = current_daemon() {
        let status = daemon.status();
        if status.is_authenticated && !status.monitoring_stopped {
            let stop = Request::NoteUserStop {
                source: "tray_stop_monitoring".to_string(),
            };
            if let Reply::Error(error) = daemon.handle(stop) {
                tracing::warn!(
                    code = %error.code,
                    details = error.details.as_deref().unwrap_or(""),
                    "could not record the stop"
                );
                return Err(anyhow::anyhow!(error.message));
            }
        }
    }
    stop_monitoring()
}

/// The app's monitor state for a running daemon's status (CLIENT-027),
/// following the core's headline (CORE-010).
fn monitor_state(status: &ServiceStatus) -> &'static str {
    match status.headline {
        StatusHeadline::SignedOut => "signed_out",
        StatusHeadline::Paused => "paused",
        _ => "running",
    }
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
            // A loop that ended, by dying, monitors nothing (CLIENT-011).
            state
                .worker
                .as_ref()
                .map(|w| (Arc::clone(&w.daemon), w.handle.is_finished())),
            state.start_error.clone(),
        )
    };
    let state = match (&daemon, &start_error) {
        (Some((_, finished)), _) if *finished => "stopped",
        (Some((daemon, _)), _) => monitor_state(&daemon.status()),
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
/// monitor fails with the core's `not_running` error (CLIENT-015).
pub fn request(request: Request) -> Reply {
    let name = request.name();
    let reply = match current_daemon() {
        Some(daemon) => daemon.handle(request),
        None => match saved_state() {
            Ok(saved) => saved.handle(request),
            Err(err) => Reply::error_details(ErrorCode::Failed, format!("{err:#}")),
        },
    };
    // CLIENT-015: the app shows the message; the log keeps the code and
    // details behind it.
    if let Some(error) = reply.failure() {
        tracing::warn!(
            request = name,
            code = %error.code,
            details = error.details.as_deref().unwrap_or(""),
            "request failed"
        );
    }
    reply
}

fn saved_state() -> Result<SavedState<HttpApiClient>> {
    let paths = ClientPaths::discover()?;
    let config = build_core_config(&paths);
    Ok(SavedState {
        config,
        state_path: paths.state_dir.join("event_state.json"),
        api: Box::new(HttpApiClient::new),
        report: Arc::new(WindowsReport::new(&paths)),
    })
}
