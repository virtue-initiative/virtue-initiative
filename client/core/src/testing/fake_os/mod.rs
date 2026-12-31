//! Fake operating systems for end-to-end tests (TESTING.md).
//!
//! [`Machine`] is the engine: one simulated device's time, power, login
//! session and screen. A profile ([`linux`], [`android`], [`macos`],
//! [`windows`], [`ios`]) adds what its real adapter does: the platform hooks
//! and which processes run when. Everything
//! above the hooks is the real core.
//!
//! The clocks can only be moved together, by something that happens to a
//! device (time passing, sleep, reboot), so a test cannot set up a state no
//! device could be in.
//!
//! To add an OS, add a file here with its hooks and a [`FakeDevice`].

pub mod android;
pub mod ios;
pub mod linux;
pub mod macos;
pub mod windows;

use std::io::Cursor;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use image::{ImageFormat, Rgb, RgbImage};

use crate::api::{
    ApiTransport, BugReportRequest, DeviceState, RegisteredDevice, UploadedBatchResponse,
};
use crate::config::Config;
use crate::daemon::Daemon;
use crate::error::{CoreError, CoreResult};
use crate::model::{BatchUpload, ChosenServer, DeviceCredentials, Screenshot, ServiceStatus};
use crate::platform::PlatformHooks;
use crate::request::Request;
use crate::testing::TestRandomSource;

/// What a person does with a device. Each profile says what that means for
/// its processes.
pub trait FakeDevice {
    fn machine(&self) -> &Machine;
    fn sign_in(&mut self, email: &str, password: &str) -> CoreResult<()>;
    /// The person uses the device, with [`Machine::show`]'s picture on screen.
    fn use_for(&mut self, time: Duration);
    /// The device is on and awake, and nobody touches it.
    fn leave_for(&mut self, time: Duration);
    /// The person locks the screen and leaves the device on.
    fn lock_for(&mut self, time: Duration);
    /// The device is suspended.
    fn sleep(&mut self, time: Duration);
    /// The person restarts the device.
    fn reboot(&mut self);
    /// The person turns monitoring off the way this OS offers: a Stop or Pause
    /// button, a command, or quitting the app.
    fn stop(&mut self) -> CoreResult<()>;
    /// The person turns it back on.
    fn resume(&mut self) -> CoreResult<()>;
    /// What the app shows when the person opens it.
    fn status(&mut self) -> CoreResult<ServiceStatus>;

    /// The process that monitors dies without warning, and whatever this OS
    /// has to bring it back does so.
    fn kill(&mut self) -> CoreResult<()> {
        Err(unsupported("kill"))
    }
    /// The person takes away the permission capture needs, in system settings.
    fn revoke(&mut self) -> CoreResult<()> {
        Err(unsupported("revoke"))
    }
    /// The person grants it again.
    fn restore(&mut self) -> CoreResult<()> {
        Err(unsupported("restore"))
    }
}

fn unsupported(action: &str) -> CoreError {
    CoreError::CommandFailed(format!("this fake OS has no `{action}`"))
}

/// The physical device. Cloning gives another handle on the same one.
#[derive(Clone)]
pub struct Machine(Arc<Mutex<State>>);

struct State {
    now_ms: i64,
    /// The real time when the device was made. It lives in the past, so the
    /// server accepts its timestamps.
    ends_ms: i64,
    /// Time since boot, with and without time spent suspended.
    boot_ms: i64,
    awake_ms: i64,
    booted_at_ms: i64,
    previous_shutdown_ms: Option<i64>,
    locked: bool,
    screen: Vec<u8>,
}

/// How long after boot a person has signed in and their apps can run.
const BOOT_MS: i64 = 30_000;
/// How long a device is off during a restart.
const OFF_MS: i64 = 30_000;

impl Machine {
    /// A device that has just booted, `ago` before the real now.
    pub fn new(ago: Duration) -> Self {
        let real_now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the system clock is after 1970")
            .as_millis() as i64;
        let now_ms = real_now - ago.as_millis() as i64;
        let machine = Self(Arc::new(Mutex::new(State {
            now_ms,
            ends_ms: real_now,
            boot_ms: BOOT_MS,
            awake_ms: BOOT_MS,
            booted_at_ms: now_ms - BOOT_MS,
            previous_shutdown_ms: None,
            locked: false,
            screen: Vec::new(),
        })));
        machine.show([255, 255, 255], [0, 0, 0]);
        machine
    }

    pub fn now_ms(&self) -> i64 {
        self.state().now_ms
    }

    /// Puts a picture on the screen: two colored halves, so that a test can
    /// tell its pictures apart after they are resized and recompressed.
    pub fn show(&self, left: [u8; 3], right: [u8; 3]) {
        let picture = RgbImage::from_fn(320, 200, |x, _| Rgb(if x < 160 { left } else { right }));
        let mut png = Cursor::new(Vec::new());
        picture
            .write_to(&mut png, ImageFormat::Png)
            .expect("a PNG encodes to memory");
        self.state().screen = png.into_inner();
    }

    fn pass(&self, ms: i64, suspended: bool) {
        let mut state = self.state();
        state.now_ms += ms;
        state.boot_ms += ms;
        if !suspended {
            state.awake_ms += ms;
        }
        assert!(
            state.now_ms <= state.ends_ms,
            "the fake device ran past the real time: start it longer ago"
        );
    }

    /// Powers off and on again. The caller drops its processes.
    fn restart(&self) {
        let shutdown_ms = self.now_ms();
        self.pass(OFF_MS + BOOT_MS, false);
        let mut state = self.state();
        state.previous_shutdown_ms = Some(shutdown_ms);
        state.booted_at_ms = state.now_ms - BOOT_MS;
        state.boot_ms = BOOT_MS;
        state.awake_ms = BOOT_MS;
        state.locked = false;
    }

    /// What is on the screen now, as a successful capture.
    fn capture(&self) -> Screenshot {
        let state = self.state();
        Screenshot {
            captured_at_ms: state.now_ms,
            bytes: state.screen.clone(),
            content_type: "image/png".to_string(),
        }
    }

    fn set_locked(&self, locked: bool) {
        self.state().locked = locked;
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().expect("fake machine lock poisoned")
    }
}

/// How one app process on the device is set up.
#[derive(Clone)]
pub struct Install<A> {
    pub api: A,
    pub config: Config,
    pub state_path: PathBuf,
}

impl<A: ApiTransport + Clone + 'static> Install<A> {
    /// Starts one app process: a real [`Daemon`] on the profile's hooks.
    fn start<P: PlatformHooks>(&self, machine: &Machine, hooks: P) -> Daemon<P, DeviceTime<A>> {
        let api = DeviceTime {
            api: self.api.clone(),
            machine: machine.clone(),
        };
        Daemon::new(self.config.clone(), hooks, api, self.state_path.clone())
            .expect("the daemon starts")
            // Screenshot and filter-check times are the same on every run.
            .with_rng(Arc::new(TestRandomSource::new()))
    }
}

/// Passes every call to the real transport, but reports the fake device's time
/// as the server's (CORE-027), since the device lives in the past.
pub struct DeviceTime<A> {
    api: A,
    machine: Machine,
}

impl<A: ApiTransport + 'static> ApiTransport for DeviceTime<A> {
    fn resolve_server(&self, address: &str) -> CoreResult<ChosenServer> {
        self.api.resolve_server(address)
    }

    fn logout(&self, api_base_url: Option<&str>, token: &str) -> CoreResult<()> {
        self.api.logout(api_base_url, token)
    }

    fn register_device(
        &self,
        api_base_url: Option<&str>,
        email: &str,
        password: &str,
        name: &str,
        platform: &str,
        app_transaction_id: Option<&str>,
        device_id: Option<&str>,
    ) -> CoreResult<RegisteredDevice> {
        self.api.register_device(
            api_base_url,
            email,
            password,
            name,
            platform,
            app_transaction_id,
            device_id,
        )
    }

    fn get_device_settings(
        &self,
        api_base_url: Option<&str>,
        token: &str,
    ) -> CoreResult<DeviceState> {
        self.api.get_device_settings(api_base_url, token)
    }

    fn upload_batch(
        &self,
        api_base_url: Option<&str>,
        token: &str,
        batch: &BatchUpload,
    ) -> CoreResult<UploadedBatchResponse> {
        self.api.upload_batch(api_base_url, token, batch)
    }

    fn take_server_time_ms(&self) -> Option<i64> {
        self.api
            .take_server_time_ms()
            .map(|_| self.machine.now_ms())
    }

    fn report_issue(
        &self,
        credentials: Option<&DeviceCredentials>,
        request: &BugReportRequest,
        log_file: Option<&[u8]>,
    ) -> CoreResult<()> {
        self.api.report_issue(credentials, request, log_file)
    }
}

/// The longest the loop waits before it looks again (daemon.rs `run_forever`).
const MAX_WAIT_MS: i64 = 60_000;

/// `Daemon::run_forever` in fake time: tick, then wait for the next wakeup.
/// With no daemon, time just passes.
fn run<P: PlatformHooks, A: ApiTransport + 'static>(
    machine: &Machine,
    daemon: Option<&Daemon<P, A>>,
    time: Duration,
) {
    let end_ms = machine.now_ms() + time.as_millis() as i64;
    while machine.now_ms() < end_ms {
        let wait_ms = match daemon {
            Some(daemon) => {
                daemon.tick_once();
                let next_ms = daemon.state_snapshot().next_wakeup_at_ms;
                (next_ms - machine.now_ms()).clamp(1_000, MAX_WAIT_MS)
            }
            None => end_ms - machine.now_ms(),
        };
        // A hook may have taken time of its own, past the end.
        machine.pass(wait_ms.min(end_ms - machine.now_ms()).max(0), false);
    }
}

/// The request an app's sign-in form sends.
fn login(email: &str, password: &str) -> Request {
    Request::Login {
        email: email.to_string(),
        password: password.to_string().into(),
        device_name: None,
        server: None,
        app_transaction_id: None,
    }
}

/// The result of a request an app sent.
fn answer(reply: crate::request::Reply) -> CoreResult<()> {
    match reply {
        crate::request::Reply::Error(err) => Err(crate::error::CoreError::CommandFailed(format!(
            "{}: {}",
            err.code, err.message
        ))),
        _ => Ok(()),
    }
}

// NO-SPEC: self-tests of the fake operating systems. They check that each fake
// behaves like its OS, not what the product should do.
#[cfg(test)]
mod tests;
