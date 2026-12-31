//! iOS, as `client/ios` behaves.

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

/// `IosPlatformHooks` (client/ios/rust/src/lib.rs). Every clock is the
/// default, the system clock, and no lock screen is reported.
#[derive(Clone)]
pub struct IosHooks {
    machine: Machine,
    /// Whether Safari has a web page to capture.
    page_visible: Arc<AtomicBool>,
}

impl ScreenshotHooks for IosHooks {
    // lib.rs `take_screenshot`: with no web page, `NothingToCapture`.
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        if !self.page_visible.load(Ordering::SeqCst) {
            return Err(CoreError::NothingToCapture);
        }
        let state = self.machine.state();
        Ok(Screenshot {
            captured_at_ms: state.now_ms,
            bytes: state.screen.clone(),
            content_type: "image/png".to_string(),
        })
    }

    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }
}

impl LifecycleHooks for IosHooks {
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }

    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }

    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }

    fn lifecycle_enabled(&self) -> bool {
        false
    }
}

type Process<A> = Daemon<IosHooks, DeviceTime<A>>;

/// SafariWebExtension/Resources/background.js: `HEARTBEAT_INTERVAL_MS`.
const MESSAGE_INTERVAL_MS: i64 = 5_000;

/// Two processes on one state file: the app and the Safari extension, each
/// with its own daemon and neither with a loop. A process exists from when
/// something needs it until the device restarts.
pub struct IosDevice<A: ApiTransport + Clone + 'static> {
    machine: Machine,
    install: Install<A>,
    page_visible: Arc<AtomicBool>,
    app: Option<Process<A>>,
    extension: Option<Process<A>>,
    /// The app group's switch, which outlives both processes
    /// (MonitoringCoordinator.swift `setMonitoringEnabled`).
    enabled: bool,
}

impl<A: ApiTransport + Clone + 'static> IosDevice<A> {
    pub const PLATFORM: &'static str = "ios";

    pub fn new(machine: Machine, install: Install<A>) -> Self {
        Self {
            machine,
            install,
            page_visible: Arc::new(AtomicBool::new(false)),
            app: None,
            extension: None,
            enabled: false,
        }
    }

    /// Whether the app and the extension processes exist.
    pub fn processes(&self) -> (bool, bool) {
        (self.app.is_some(), self.extension.is_some())
    }

    fn hooks(&self) -> IosHooks {
        IosHooks {
            machine: self.machine.clone(),
            page_visible: self.page_visible.clone(),
        }
    }

    fn open_app(&mut self) -> &Process<A> {
        if self.app.is_none() {
            self.app = Some(self.install.start(&self.machine, self.hooks()));
        }
        self.app.as_ref().expect("just started")
    }

    /// One message from background.js, as `SafariWebExtensionHandler` takes
    /// it: nothing while the app is paused, else one tick.
    fn message(&mut self) {
        if !self.enabled {
            return;
        }
        if self.extension.is_none() {
            self.extension = Some(self.install.start(&self.machine, self.hooks()));
        }
        self.extension.as_ref().expect("just started").tick_once();
    }
}

impl<A: ApiTransport + Clone + 'static> FakeDevice for IosDevice<A> {
    fn machine(&self) -> &Machine {
        &self.machine
    }

    fn sign_in(&mut self, email: &str, password: &str) -> CoreResult<()> {
        answer(self.open_app().handle_once(Request::Login {
            email: email.to_string(),
            password: password.to_string().into(),
            device_name: None,
            server: None,
            app_transaction_id: None,
        }))?;
        self.enabled = true;
        Ok(())
    }

    /// Browsing in Safari. This is the only time the extension runs.
    fn use_for(&mut self, time: Duration) {
        let end_ms = self.machine.now_ms() + time.as_millis() as i64;
        self.page_visible.store(true, Ordering::SeqCst);
        while self.machine.now_ms() < end_ms {
            self.message();
            let left_ms = end_ms - self.machine.now_ms();
            self.machine.pass(MESSAGE_INTERVAL_MS.min(left_ms), false);
        }
        self.page_visible.store(false, Ordering::SeqCst);
    }

    // With Safari not in use, nothing of ours runs.
    fn leave_for(&mut self, time: Duration) {
        self.machine.pass(time.as_millis() as i64, false);
    }

    // The hooks report no lock screen, and Safari is not in use.
    fn lock_for(&mut self, time: Duration) {
        self.leave_for(time);
    }

    fn sleep(&mut self, time: Duration) {
        self.machine.pass(time.as_millis() as i64, true);
    }

    // Both processes are killed with no chance to flush, and nothing starts
    // them again until the person opens something.
    fn reboot(&mut self) {
        self.app = None;
        self.extension = None;
        self.machine.restart();
    }

    // MonitoringCoordinator.swift: the pause button records the stop in the
    // core, then turns the extension off.
    fn stop(&mut self) -> CoreResult<()> {
        answer(self.open_app().handle_once(Request::NoteUserStop {
            source: "ios_pause_button".to_string(),
        }))?;
        self.enabled = false;
        Ok(())
    }

    fn resume(&mut self) -> CoreResult<()> {
        answer(self.open_app().handle_once(Request::NoteUserStart))?;
        self.enabled = true;
        Ok(())
    }

    // lib.rs `status_from_state_file`, in an app process that has started.
    fn status(&mut self) -> CoreResult<ServiceStatus> {
        self.open_app();
        let state: DaemonState = crate::state::read_state(&self.install.state_path);
        Ok(status::build(&state, &self.install.config, false))
    }
}
