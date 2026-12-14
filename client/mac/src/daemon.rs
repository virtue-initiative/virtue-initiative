use std::sync::Arc;

use anyhow::Result;
use tokio::sync::mpsc;
use virtue_core::Daemon;
use virtue_core::api::HttpApiClient;

use crate::capture::MacPlatformHooks;
use crate::config::{ClientPaths, build_core_config};
use crate::power::spawn_wake_watcher;
use crate::report::MacReport;

type MacDaemon = Daemon<MacPlatformHooks, HttpApiClient>;

/// Installs the process-wide `tracing` subscriber, writing daily-rotated
/// plain-text logs to `paths.logs_dir` (`~/Library/Logs/virtue.<date>.log`).
/// The returned guard must be kept alive for the life of the process —
/// dropping it stops the background writer thread that flushes buffered log
/// lines.
///
/// A launchd stdout/stderr redirect (see `launch_agent.rs`) remains as a
/// fallback safety net for output emitted before this installs, or panics
/// that bypass `tracing` entirely.
pub fn init_logging(paths: &ClientPaths) -> tracing_appender::non_blocking::WorkerGuard {
    if let Err(err) = std::fs::create_dir_all(&paths.logs_dir) {
        eprintln!(
            "failed to create logs dir {}: {err}",
            paths.logs_dir.display()
        );
    }
    if let Err(err) = virtue_core::logging::prune_old_logs(
        &paths.logs_dir,
        &virtue_core::logging::DEFAULT_FILE_LOG_POLICY,
    ) {
        eprintln!("failed to prune old logs: {err}");
    }

    // Matches the Windows client's `Builder` usage: an explicit `.log` suffix
    // (the plain `rolling::daily` constructor leaves the filename extensionless,
    // e.g. `virtue.2026-08-22` with no suffix at all).
    let file_appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(virtue_core::logging::DEFAULT_FILE_LOG_POLICY.file_name_prefix)
        .filename_suffix("log")
        .build(&paths.logs_dir);

    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        tracing_subscriber::EnvFilter::new(virtue_core::logging::default_filter_directive(cfg!(
            debug_assertions
        )))
    });

    match file_appender {
        Ok(file_appender) => {
            let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_writer(non_blocking)
                .with_ansi(false)
                .init();
            guard
        }
        Err(err) => {
            eprintln!(
                "failed to open log file in {}: {err}",
                paths.logs_dir.display()
            );
            let (non_blocking, guard) = tracing_appender::non_blocking(std::io::stderr());
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_writer(non_blocking)
                .with_ansi(false)
                .init();
            guard
        }
    }
}

pub fn run_daemon(paths: &ClientPaths) -> Result<()> {
    let paths = paths.clone();

    let result = tokio::runtime::Runtime::new()
        .map_err(anyhow::Error::from)
        .and_then(|runtime| runtime.block_on(run_daemon_service_loop(&paths)));
    if let Err(err) = result {
        tracing::error!(error = %format!("{err:#}"), "daemon: fatal error, exiting");
        std::process::exit(1);
    }
    std::process::exit(0);
}

async fn run_daemon_service_loop(paths: &ClientPaths) -> Result<()> {
    paths.ensure_dirs()?;

    let config = build_core_config(paths);
    let state_path = paths.state_dir.join("event_state.json");
    let platform = MacPlatformHooks::new();

    let daemon: Arc<MacDaemon> = Arc::new(tokio::task::block_in_place(|| {
        let api = HttpApiClient::new(&config)?;
        Daemon::new(config, platform, api, state_path)
            .map(|daemon| daemon.with_report_hooks(Arc::new(MacReport::new(paths))))
    })?);

    virtue_core::ipc::spawn_server(paths.state_dir.join("daemon.sock"), Arc::clone(&daemon));

    let (signal_tx, mut signal_rx) = mpsc::unbounded_channel::<String>();
    spawn_signal_handler(Arc::clone(&daemon), signal_tx);

    // Flush the batch promptly after waking from sleep rather than waiting
    // out the batch interval. This is daemon-loop UX plumbing, not part of
    // the core alerting model. See `client/mac/DESIGN.md`.
    let (wake_tx, mut wake_rx) = mpsc::unbounded_channel::<()>();
    spawn_wake_watcher(wake_tx);

    let loop_daemon = Arc::clone(&daemon);
    let mut loop_task = tokio::task::spawn_blocking(move || loop_daemon.run_forever());

    // Purely event-driven: this task sleeps until a signal, a wake, or the
    // daemon loop exiting on its own.
    loop {
        tokio::select! {
            signal = signal_rx.recv() => {
                if signal.is_some() {
                    daemon.request_stop();
                }
                break;
            }
            Some(()) = wake_rx.recv() => {
                tokio::task::block_in_place(|| daemon.flush_batch_now());
            }
            _ = &mut loop_task => return Ok(()),
        }
    }

    daemon.request_stop();
    let _ = loop_task.await;
    Ok(())
}

fn spawn_signal_handler(daemon: Arc<MacDaemon>, signal_tx: mpsc::UnboundedSender<String>) {
    tokio::spawn(async move {
        use tokio::signal::unix::{SignalKind, signal};

        let mut sigterm = match signal(SignalKind::terminate()) {
            Ok(signal) => signal,
            Err(_) => return,
        };
        let mut sigint = signal(SignalKind::interrupt()).ok();

        let signal_name = tokio::select! {
            _ = sigterm.recv() => "SIGTERM",
            _ = async {
                match sigint.as_mut() {
                    Some(signal) => signal.recv().await,
                    None => std::future::pending::<Option<()>>().await,
                }
            } => "SIGINT",
        };

        daemon.request_stop();
        let _ = signal_tx.send(signal_name.to_string());
    });
}
