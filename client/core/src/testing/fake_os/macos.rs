//! macOS, as `client/mac` behaves: a daemon that launchd runs, and an app
//! that starts it and stops it.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::{DeviceTime, FakeDevice, Install, Machine, answer};
use crate::api::ApiTransport;
use crate::daemon::{Daemon, DaemonState};
use crate::error::{CoreError, CoreResult};
use crate::model::{Screenshot, ServiceStatus};
use crate::module::status;
use crate::platform::{LifecycleHooks, ScreenshotHooks};
use crate::request::Request;

/// How long launchd takes to start a daemon again. The code does not say, so
/// this is a stand-in.
const RELAUNCH_MS: i64 = 10_000;
const MINUTE_MS: i64 = 60_000;

/// `MacPlatformHooks` (client/mac/src/capture.rs).
#[derive(Clone)]
pub struct MacHooks {
    machine: Machine,
    /// The Screen Recording permission.
    screen_recording: Arc<AtomicBool>,
}

impl ScreenshotHooks for MacHooks {
    // capture.rs: permission is checked before every capture, and without it
    // the capture fails rather than showing a bare desktop (CLIENT-025).
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        if !self.screen_recording.load(Ordering::SeqCst) {
            return Err(CoreError::CommandFailed(
                "screen recording permission missing".to_string(),
            ));
        }
        Ok(self.machine.capture())
    }

    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }

    // capture.rs: the session's lock flag or a screensaver process.
    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        Ok(self.machine.state().locked)
    }
}

impl LifecycleHooks for MacHooks {
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }

    // capture.rs: `mach_absolute_time`, which stops during sleep.
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.state().awake_ms)
    }

    // capture.rs: `mach_continuous_time`, which counts it.
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.state().boot_ms)
    }

    // capture.rs reads `last`, which gives no seconds.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        let login_ms = self.machine.state().booted_at_ms + super::BOOT_MS;
        Ok(Some(login_ms - login_ms % MINUTE_MS))
    }

    // capture.rs: `last`'s "shutdown time" line, to the minute too.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        let shutdown_ms = self.machine.state().previous_shutdown_ms;
        Ok(shutdown_ms.map(|ms| ms - ms % MINUTE_MS))
    }
}

type Process<A> = Daemon<MacHooks, DeviceTime<A>>;

/// The LaunchAgent's daemon (client/mac/src/daemon.rs). The app has no state
/// of its own here: it is what starts and unloads that daemon.
pub struct MacDevice<A: ApiTransport + Clone + 'static> {
    hooks: MacHooks,
    install: Install<A>,
    /// `None` while the agent is unloaded, after the person quit.
    daemon: Option<Process<A>>,
}

impl<A: ApiTransport + Clone + 'static> MacDevice<A> {
    pub const PLATFORM: &'static str = "macos";

    /// An installed app that is open, with Screen Recording granted.
    pub fn new(machine: Machine, install: Install<A>) -> Self {
        let mut device = Self {
            hooks: MacHooks {
                machine,
                screen_recording: Arc::new(AtomicBool::new(true)),
            },
            install,
            daemon: None,
        };
        device.open_app();
        device
    }

    pub fn hooks(&self) -> MacHooks {
        self.hooks.clone()
    }

    /// Whether the daemon's process exists.
    pub fn daemon_running(&self) -> bool {
        self.daemon.is_some()
    }

    // MonitoringCoordinator.swift: launching the app makes sure the daemon
    // runs (launch_agent.rs `ensure_agent_running`).
    fn open_app(&mut self) -> &Process<A> {
        if self.daemon.is_none() {
            self.daemon = Some(self.install.start(&self.hooks.machine, self.hooks.clone()));
        }
        self.daemon.as_ref().expect("just started")
    }

    // daemon.rs: SIGTERM asks the loop to stop, which flushes once more.
    fn terminate(&mut self) {
        if let Some(daemon) = self.daemon.take() {
            daemon.request_stop();
            daemon.tick_once();
        }
    }

    fn run(&mut self, time: Duration) {
        super::run(&self.hooks.machine, self.daemon.as_ref(), time);
    }
}

impl<A: ApiTransport + Clone + 'static> FakeDevice for MacDevice<A> {
    fn machine(&self) -> &Machine {
        &self.hooks.machine
    }

    fn sign_in(&mut self, email: &str, password: &str) -> CoreResult<()> {
        answer(self.open_app().handle_once(super::login(email, password)))
    }

    fn use_for(&mut self, time: Duration) {
        self.run(time);
    }

    fn leave_for(&mut self, time: Duration) {
        self.run(time);
    }

    fn lock_for(&mut self, time: Duration) {
        self.hooks.machine.set_locked(true);
        self.run(time);
        self.hooks.machine.set_locked(false);
    }

    // daemon.rs: the daemon hears that the Mac woke, and sends what it holds
    // at once (power.rs).
    fn sleep(&mut self, time: Duration) {
        self.hooks.machine.pass(time.as_millis() as i64, true);
        if let Some(daemon) = &self.daemon {
            daemon.handle_once(Request::FlushBatchNow);
        }
    }

    // The app is a login item, so it opens at sign-in, even after a Quit, and
    // starts the daemon (MonitoringCoordinator.swift).
    fn reboot(&mut self) {
        self.terminate();
        self.hooks.machine.restart();
        self.open_app();
    }

    // MonitoringCoordinator.swift `stopMonitoringAndQuit`, through
    // client/mac/rust/src/lib.rs `virtue_mac_native_stop_daemon`: records the
    // stop, unless signed out or paused already, then unloads the agent.
    // Nothing of ours runs after that.
    fn stop(&mut self) -> CoreResult<()> {
        let daemon = self.open_app();
        let status = daemon.status();
        if status.is_authenticated && !status.monitoring_stopped {
            answer(daemon.handle_once(Request::NoteUserStop {
                source: "mac_app_stop".to_string(),
            }))?;
        }
        self.terminate();
        Ok(())
    }

    // Opening the app again starts the daemon, still paused. Then the window's
    // "Resume Monitoring".
    fn resume(&mut self) -> CoreResult<()> {
        answer(self.open_app().handle_once(Request::NoteUserStart))
    }

    // Opening the app to look starts the daemon.
    fn status(&mut self) -> CoreResult<ServiceStatus> {
        self.open_app();
        let state: DaemonState = crate::state::read_state(&self.install.state_path);
        Ok(status::build(&state, &self.install.config, true))
    }

    // launch_agent.rs: `KeepAlive`, so launchd starts a daemon that died.
    fn kill(&mut self) -> CoreResult<()> {
        if self.daemon.take().is_some() {
            self.hooks.machine.pass(RELAUNCH_MS, false);
            self.open_app();
        }
        Ok(())
    }

    // The daemon runs on; only its captures fail.
    fn revoke(&mut self) -> CoreResult<()> {
        self.hooks.screen_recording.store(false, Ordering::SeqCst);
        Ok(())
    }

    fn restore(&mut self) -> CoreResult<()> {
        self.hooks.screen_recording.store(true, Ordering::SeqCst);
        Ok(())
    }
}
