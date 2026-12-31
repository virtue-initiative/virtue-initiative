//! Android, as `client/android` behaves. `lib.rs` is
//! client/android/rust/src/lib.rs; the Kotlin files are in
//! client/android/app/src/main/java/org/virtueinitiative/virtue.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use super::{DeviceTime, FakeDevice, Install, Machine, answer};
use crate::api::ApiTransport;
use crate::daemon::Daemon;
use crate::error::{CoreError, CoreResult};
use crate::model::{Screenshot, ServiceStatus};
use crate::platform::{LifecycleHooks, ScreenshotHooks};
use crate::request::Request;

/// ProtectedScreen.kt `CONFIRM_AFTER_MS`: a blocked picture is taken again
/// this much later, and the second answer counts.
const CONFIRM_AFTER_MS: i64 = 8_000;
/// VirtueAccessibilityService.kt `TOO_SOON_PAUSE_MS`.
const TOO_SOON_PAUSE_MS: i64 = 1_000;
/// Android refuses a second screenshot this soon after one. The code only says
/// its limit is shorter than the pause above, so any such value does here.
const SHOT_INTERVAL_MS: i64 = 333;
/// The source of both the stop and the resume that the Accessibility service
/// records (VirtueAccessibilityService.kt and lib.rs `nativeRunDaemonLoop`).
const ACCESSIBILITY_OFF: &str = "accessibility_off";

/// What the phone is set to, shared by the hooks and the device.
#[derive(Default)]
struct Settings {
    /// Whether the Accessibility service is on.
    accessibility: bool,
    /// A window that blocks screenshots, and whether it is a browser's.
    protected: Option<bool>,
    /// `Machine::now_ms` of the last screenshot Android allowed.
    last_shot_ms: Option<i64>,
}

/// `AndroidPlatformHooks` (lib.rs).
#[derive(Clone)]
pub struct AndroidHooks {
    machine: Machine,
    settings: Arc<Mutex<Settings>>,
}

impl AndroidHooks {
    fn settings(&self) -> MutexGuard<'_, Settings> {
        self.settings.lock().expect("fake settings lock poisoned")
    }

    /// Android's `takeScreenshot`, which refuses one too soon after another.
    fn shoot(&self) -> Option<Screenshot> {
        let now_ms = self.machine.now_ms();
        let mut settings = self.settings();
        if settings
            .last_shot_ms
            .is_some_and(|last| now_ms - last < SHOT_INTERVAL_MS)
        {
            return None;
        }
        settings.last_shot_ms = Some(now_ms);
        Some(self.machine.capture())
    }

    // VirtueAccessibilityService.kt `captureOnce`, with ProtectedScreen.kt
    // `retryTooSoon`: a refused screenshot is tried once more after a pause.
    fn capture_once(&self) -> CoreResult<Screenshot> {
        self.shoot()
            .or_else(|| {
                self.machine.pass(TOO_SOON_PAUSE_MS, false);
                self.shoot()
            })
            .ok_or_else(|| CoreError::CommandFailed("screenshot capture failed".to_string()))
    }
}

impl ScreenshotHooks for AndroidHooks {
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        // lib.rs: with no active service the permission is missing.
        if !self.settings().accessibility {
            return Err(CoreError::CommandFailed(
                "capture permission missing".to_string(),
            ));
        }
        let shot = self.capture_once()?;
        if self.settings().protected.is_none() {
            return Ok(shot);
        }
        // ProtectedScreen.kt `confirmed`.
        self.machine.pass(CONFIRM_AFTER_MS, false);
        let shot = self.capture_once()?;
        match self.settings().protected {
            Some(browser) => Err(CoreError::ProtectedScreen { browser }),
            None => Ok(shot),
        }
    }

    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }

    // lib.rs: `!PowerManager.isInteractive`, so only a screen that is off.
    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        Ok(self.machine.state().locked)
    }
}

impl LifecycleHooks for AndroidHooks {
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.now_ms())
    }

    // lib.rs: `SystemClock.uptimeMillis`, which stops in deep sleep.
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.state().awake_ms)
    }

    // lib.rs: `SystemClock.elapsedRealtime`, which counts it.
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        Ok(self.machine.state().boot_ms)
    }

    // lib.rs: now less `elapsedRealtime`, so when the phone booted, not when
    // anyone unlocked it.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(Some(self.machine.state().booted_at_ms))
    }

    // lib.rs: Android reports no logout.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }
}

/// One app process. Its Accessibility service runs the daemon's loop, so
/// there is a loop exactly while that service is on.
pub struct AndroidDevice<A: ApiTransport + Clone + 'static> {
    hooks: AndroidHooks,
    install: Install<A>,
    daemon: Daemon<AndroidHooks, DeviceTime<A>>,
}

impl<A: ApiTransport + Clone + 'static> AndroidDevice<A> {
    pub const PLATFORM: &'static str = "android";

    /// An installed app whose Accessibility service the person has turned on.
    pub fn new(machine: Machine, install: Install<A>) -> Self {
        let hooks = AndroidHooks {
            machine: machine.clone(),
            settings: Arc::new(Mutex::new(Settings {
                accessibility: true,
                ..Settings::default()
            })),
        };
        let daemon = install.start(&machine, hooks.clone());
        let device = Self {
            hooks,
            install,
            daemon,
        };
        device.connect();
        device
    }

    pub fn hooks(&self) -> AndroidHooks {
        self.hooks.clone()
    }

    /// Opens a window that blocks screenshots (`Some(is_it_a_browser)`), or
    /// closes it.
    pub fn protect(&mut self, window: Option<bool>) {
        self.hooks.settings().protected = window;
    }

    // lib.rs `nativeRunDaemonLoop`, from `onServiceConnected`: starting the
    // loop ends a stop that turning Accessibility off recorded, and no other.
    fn connect(&self) {
        self.daemon.queue_note_user_start(ACCESSIBILITY_OFF);
    }

    fn enabled(&self) -> bool {
        self.hooks.settings().accessibility
    }

    fn run(&mut self, time: Duration) {
        let daemon = self.enabled().then_some(&self.daemon);
        super::run(&self.hooks.machine, daemon, time);
    }
}

impl<A: ApiTransport + Clone + 'static> FakeDevice for AndroidDevice<A> {
    fn machine(&self) -> &Machine {
        &self.hooks.machine
    }

    fn sign_in(&mut self, email: &str, password: &str) -> CoreResult<()> {
        answer(self.daemon.handle_once(super::login(email, password)))
    }

    fn use_for(&mut self, time: Duration) {
        self.run(time);
    }

    fn leave_for(&mut self, time: Duration) {
        self.run(time);
    }

    // Locking turns the screen off.
    fn lock_for(&mut self, time: Duration) {
        self.hooks.machine.set_locked(true);
        self.run(time);
        self.hooks.machine.set_locked(false);
    }

    fn sleep(&mut self, time: Duration) {
        self.hooks.machine.pass(time.as_millis() as i64, true);
    }

    // No receiver for shutdown (AndroidManifest.xml), so there is no last
    // flush. Android starts the Accessibility service again after boot, if it
    // is still on (BootReceiver.kt), with nobody opening the app.
    fn reboot(&mut self) {
        self.hooks.machine.restart();
        self.hooks.settings().last_shot_ms = None;
        self.daemon = self.install.start(&self.hooks.machine, self.hooks.clone());
        if self.enabled() {
            self.connect();
        }
    }

    // MainActivity.kt: the pause button. The service and its loop stay.
    fn stop(&mut self) -> CoreResult<()> {
        answer(self.daemon.handle_once(Request::NoteUserStop {
            source: "android_pause_button".to_string(),
        }))
    }

    fn resume(&mut self) -> CoreResult<()> {
        answer(self.daemon.handle_once(Request::NoteUserStart))
    }

    fn status(&mut self) -> CoreResult<ServiceStatus> {
        Ok(self.daemon.status())
    }

    // VirtueAccessibilityService.kt `onDestroy`: records a user stop, then
    // ends the loop.
    fn revoke(&mut self) -> CoreResult<()> {
        if !self.enabled() {
            return Ok(());
        }
        if self.daemon.status().is_authenticated {
            answer(self.daemon.handle_once(Request::NoteUserStop {
                source: ACCESSIBILITY_OFF.to_string(),
            }))?;
        }
        self.daemon.request_stop();
        self.daemon.tick_once();
        self.hooks.settings().accessibility = false;
        Ok(())
    }

    fn restore(&mut self) -> CoreResult<()> {
        self.hooks.settings().accessibility = true;
        self.connect();
        Ok(())
    }
}
