//! Linux, as `client/linux` behaves.

use std::time::Duration;

use super::{DeviceTime, FakeDevice, Install, Machine, answer};
use crate::api::ApiTransport;
use crate::daemon::Daemon;
use crate::error::CoreResult;
use crate::model::{Screenshot, ServiceStatus};
use crate::platform::{LifecycleHooks, ScreenshotHooks};
use crate::request::Request;

/// `LinuxPlatformHooks` (client/linux/src/capture.rs).
#[derive(Clone)]
pub struct LinuxHooks(pub(super) Machine);

impl ScreenshotHooks for LinuxHooks {
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        let state = self.0.state();
        Ok(Screenshot {
            captured_at_ms: state.now_ms,
            bytes: state.screen.clone(),
            content_type: "image/png".to_string(),
        })
    }

    // The default trait method: the system clock.
    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        Ok(self.0.now_ms())
    }

    // capture.rs: logind's LockedHint or the screensaver's GetActive.
    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        Ok(self.0.state().locked)
    }
}

impl LifecycleHooks for LinuxHooks {
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.now_ms())
    }

    // capture.rs: CLOCK_MONOTONIC, which stops during suspend.
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.state().awake_ms)
    }

    // capture.rs: CLOCK_BOOTTIME, which counts suspend.
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.0.state().boot_ms)
    }

    // capture.rs: when logind's graphical session started.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(Some(self.0.state().booted_at_ms + super::BOOT_MS))
    }

    // capture.rs: the last journal entry of the previous boot, and `None`
    // before there is one. Signing out without a reboot does not move it.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(self.0.state().previous_shutdown_ms)
    }
}

/// packaging/systemd/virtue.service: `RestartSec=5`.
const RESTART_MS: i64 = 5_000;
/// `Daemon::run_forever` never waits longer than this.
const MAX_WAIT_MS: i64 = 60_000;

/// One long-running daemon (daemon.rs `run_daemon`), started with the session
/// and restarted by systemd. The CLI and tray reach it over its socket.
pub struct LinuxDevice<A: ApiTransport + Clone + 'static> {
    machine: Machine,
    install: Install<A>,
    daemon: Daemon<LinuxHooks, DeviceTime<A>>,
}

impl<A: ApiTransport + Clone + 'static> LinuxDevice<A> {
    pub const PLATFORM: &'static str = "linux";

    pub fn new(machine: Machine, install: Install<A>) -> Self {
        let daemon = install.start(&machine, LinuxHooks(machine.clone()));
        Self {
            machine,
            install,
            daemon,
        }
    }

    /// The daemon dies without warning, and systemd starts it again.
    pub fn crash(&mut self) {
        self.machine.pass(RESTART_MS, false);
        self.start();
    }

    fn start(&mut self) {
        self.daemon = self
            .install
            .start(&self.machine, LinuxHooks(self.machine.clone()));
    }

    /// `Daemon::run_forever` in fake time: tick, then wait for the next wakeup.
    fn run(&mut self, time: Duration) {
        let end_ms = self.machine.now_ms() + time.as_millis() as i64;
        while self.machine.now_ms() < end_ms {
            self.daemon.tick_once();
            let now_ms = self.machine.now_ms();
            let next_ms = self.daemon.state_snapshot().next_wakeup_at_ms;
            let wait_ms = (next_ms - now_ms).clamp(1_000, MAX_WAIT_MS);
            self.machine.pass(wait_ms.min(end_ms - now_ms), false);
        }
    }
}

impl<A: ApiTransport + Clone + 'static> FakeDevice for LinuxDevice<A> {
    fn machine(&self) -> &Machine {
        &self.machine
    }

    fn sign_in(&mut self, email: &str, password: &str) -> CoreResult<()> {
        answer(self.daemon.handle_once(Request::Login {
            email: email.to_string(),
            password: password.to_string().into(),
            device_name: None,
            server: None,
            app_transaction_id: None,
        }))
    }

    // The daemon runs the same whether or not anyone is at the screen.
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

    // Shutting down sends SIGTERM (main.rs calls `request_stop`), which makes
    // one last flush. After the reboot the session starts a new process.
    fn reboot(&mut self) {
        self.daemon.request_stop();
        self.daemon.tick_once();
        self.machine.restart();
        self.start();
    }

    // main.rs: `virtue daemon stop` and `start`. The process keeps running.
    fn stop(&mut self) -> CoreResult<()> {
        answer(self.daemon.handle_once(Request::NoteUserStop {
            source: "cli_daemon_stop".to_string(),
        }))
    }

    fn resume(&mut self) -> CoreResult<()> {
        answer(self.daemon.handle_once(Request::NoteUserStart))
    }

    fn status(&mut self) -> CoreResult<ServiceStatus> {
        Ok(self.daemon.status())
    }
}
