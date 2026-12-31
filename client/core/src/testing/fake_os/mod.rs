//! Fake operating systems for end-to-end tests (TESTING.md).
//!
//! [`Machine`] is the engine: one simulated device's time, power, login
//! session and screen. A profile ([`linux`], [`ios`]) adds what its real
//! adapter does: the platform hooks and which processes run when. Everything
//! above the hooks is the real core.
//!
//! The clocks can only be moved together, by something that happens to a
//! device (time passing, sleep, reboot), so a test cannot set up a state no
//! device could be in.
//!
//! To add an OS, add a file here with its hooks and a [`FakeDevice`].

pub mod ios;
pub mod linux;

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
use crate::error::CoreResult;
use crate::model::{BatchUpload, ChosenServer, DeviceCredentials, ServiceStatus};
use crate::platform::PlatformHooks;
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
    /// The device stays on and awake, but the app is kept from running.
    fn hold_for(&mut self, time: Duration) {
        self.machine().pass(time.as_millis() as i64, false);
    }
    /// The person restarts the device.
    fn reboot(&mut self);
    /// The person presses the app's Stop (or Pause) button.
    fn stop(&mut self) -> CoreResult<()>;
    /// The person presses the app's Resume button.
    fn resume(&mut self) -> CoreResult<()>;
    /// What the app shows when the person opens it.
    fn status(&mut self) -> CoreResult<ServiceStatus>;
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
    /// What the stand-in content detector says about `screen`, 0 to 1.
    screen_risk: f32,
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
            screen_risk: 0.0,
        })));
        machine.show([255, 255, 255], [0, 0, 0]);
        machine
    }

    pub fn now_ms(&self) -> i64 {
        self.state().now_ms
    }

    /// Puts a picture on the screen: two colored halves, so that a test can
    /// tell its pictures apart after they are resized and recompressed. The
    /// content detector finds nothing in it.
    pub fn show(&self, left: [u8; 3], right: [u8; 3]) {
        self.show_scored(left, right, 0.0);
    }

    /// [`Machine::show`], for a picture the stand-in content detector gives
    /// `risk`. The picture itself is as plain as any other.
    pub fn show_scored(&self, left: [u8; 3], right: [u8; 3], risk: f32) {
        let picture = RgbImage::from_fn(320, 200, |x, _| Rgb(if x < 160 { left } else { right }));
        let mut png = Cursor::new(Vec::new());
        picture
            .write_to(&mut png, ImageFormat::Png)
            .expect("a PNG encodes to memory");
        let mut state = self.state();
        state.screen = png.into_inner();
        state.screen_risk = risk;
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
        let screen = machine.clone();
        Daemon::new(self.config.clone(), hooks, api, self.state_path.clone())
            .expect("the daemon starts")
            // Screenshot and filter-check times are the same on every run.
            .with_rng(Arc::new(TestRandomSource::new()))
            // No story depends on the real detector (TESTING.md).
            .with_stand_in_detector(move || screen.state().screen_risk)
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
