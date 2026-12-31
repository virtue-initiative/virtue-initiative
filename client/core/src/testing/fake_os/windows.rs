//! Windows, as `client/windows` behaves: monitoring runs inside the app, and
//! a scheduled task starts an app that died.

use std::time::Duration;

use super::{DeviceTime, FakeDevice, Install, Machine, answer};
use crate::api::ApiTransport;
use crate::daemon::Daemon;
use crate::error::CoreResult;
use crate::model::{Screenshot, ServiceStatus};
use crate::platform::{LifecycleHooks, ScreenshotHooks};
use crate::request::Request;

/// How often the watchdog task looks for the app (CLIENT-028,
/// RestartWatchdog). An app that dies just after a look is down this long.
const WATCHDOG_MS: i64 = 60_000;

/// `WindowsPlatformHooks` (client/windows/src/capture.rs).
#[derive(Clone)]
pub struct WindowsHooks(Machine);

impl ScreenshotHooks for WindowsHooks {
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        Ok(self.0.capture())
    }

    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        Ok(self.0.now_ms())
    }

    // capture.rs: a screensaver, a locked session, or a desktop it can't open.
    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        Ok(self.0.state().locked)
    }
}

impl LifecycleHooks for WindowsHooks {
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.now_ms())
    }

    // capture.rs: `QueryUnbiasedInterruptTime`, which stops during sleep.
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.state().awake_ms)
    }

    // capture.rs: `QueryInterruptTime`, which counts it.
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.state().boot_ms)
    }

    // capture.rs: when the user's logon session started.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(Some(self.0.state().booted_at_ms + super::BOOT_MS))
    }

    // capture.rs: the later of the registry's clean shutdown time and the last
    // event log entry before this boot, which covers a power cut.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(self.0.state().previous_shutdown_ms)
    }
}

type Process<A> = Daemon<WindowsHooks, DeviceTime<A>>;

/// The app, whose thread runs the daemon's loop (resident_monitor.rs).
pub struct WindowsDevice<A: ApiTransport + Clone + 'static> {
    machine: Machine,
    install: Install<A>,
    /// `None` while the app is not running.
    app: Option<Process<A>>,
    /// The `VirtueResidentWatchdog` task (CLIENT-028).
    watchdog: bool,
}

impl<A: ApiTransport + Clone + 'static> WindowsDevice<A> {
    pub const PLATFORM: &'static str = "windows";

    /// An installed app that is open.
    pub fn new(machine: Machine, install: Install<A>) -> Self {
        let mut device = Self {
            machine,
            install,
            app: None,
            watchdog: false,
        };
        device.open_app();
        device
    }

    /// Whether the app is running, and whether the watchdog task exists.
    pub fn app_and_watchdog(&self) -> (bool, bool) {
        (self.app.is_some(), self.watchdog)
    }

    // App.xaml.cs: every launch starts monitoring and registers the watchdog.
    fn open_app(&mut self) -> &Process<A> {
        if self.app.is_none() {
            let hooks = WindowsHooks(self.machine.clone());
            self.app = Some(self.install.start(&self.machine, hooks));
            self.watchdog = true;
        }
        self.app.as_ref().expect("just started")
    }

    // resident_monitor.rs `stop_monitoring`: the loop ends with one last flush.
    fn end_loop(&mut self) {
        if let Some(daemon) = self.app.take() {
            daemon.request_stop();
            daemon.tick_once();
        }
    }

    fn run(&mut self, time: Duration) {
        super::run(&self.machine, self.app.as_ref(), time);
    }
}

impl<A: ApiTransport + Clone + 'static> FakeDevice for WindowsDevice<A> {
    fn machine(&self) -> &Machine {
        &self.machine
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
        self.machine.set_locked(true);
        self.run(time);
        self.machine.set_locked(false);
    }

    fn sleep(&mut self, time: Duration) {
        self.machine.pass(time.as_millis() as i64, true);
    }

    // App.xaml.cs `HandleSystemShutdown` flushes. The `VirtueTrayStartup` task
    // (Package.appxmanifest) opens the app at sign-in, even after an Exit.
    fn reboot(&mut self) {
        self.end_loop();
        self.machine.restart();
        self.open_app();
    }

    // App.xaml.cs `RequestResidentShutdownAsync`, the tray's Exit: records the
    // stop (resident_monitor.rs `stop_monitoring_from_tray_exit`), deletes the
    // watchdog and quits.
    fn stop(&mut self) -> CoreResult<()> {
        let daemon = self.open_app();
        let status = daemon.status();
        if status.is_authenticated && !status.monitoring_stopped {
            answer(daemon.handle_once(Request::NoteUserStop {
                source: "tray_stop_monitoring".to_string(),
            }))?;
        }
        self.watchdog = false;
        self.end_loop();
        Ok(())
    }

    // Opening the app again, still paused, then the window's Resume.
    fn resume(&mut self) -> CoreResult<()> {
        answer(self.open_app().handle_once(Request::NoteUserStart))
    }

    fn status(&mut self) -> CoreResult<ServiceStatus> {
        Ok(self.open_app().status())
    }

    // The loop dies with the app, with no flush. The watchdog opens it again
    // at its next look (CLIENT-028).
    fn kill(&mut self) -> CoreResult<()> {
        if self.app.take().is_some() && self.watchdog {
            self.machine.pass(WATCHDOG_MS, false);
            self.open_app();
        }
        Ok(())
    }
}
