//! NO-SPEC: self-tests of the fake operating systems. They check that each
//! fake behaves like its OS, not what the product should do.

use std::path::PathBuf;
use std::time::Duration;

use super::android::AndroidDevice;
use super::ios::IosDevice;
use super::linux::{LinuxDevice, LinuxHooks};
use super::macos::MacDevice;
use super::windows::WindowsDevice;
use super::{FakeDevice, Install, Machine};
use crate::config::Config;
use crate::error::CoreError;
use crate::platform::{LifecycleHooks, ScreenshotHooks};
use crate::testing::MockApiClient;

const HOUR: Duration = Duration::from_secs(60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

struct Fake {
    api: MockApiClient,
    dir: PathBuf,
}

impl Fake {
    fn new(test: &str) -> (Self, Install<MockApiClient>) {
        let dir =
            std::env::temp_dir().join(format!("virtue-fake-os-{}-{test}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let api = MockApiClient::new();
        let install = Install {
            api: api.clone(),
            config: Config::new(
                "http://fake.test",
                test,
                "test",
                dir.clone(),
                Duration::from_secs(20 * 60),
                Duration::from_secs(60),
            ),
            state_path: dir.join("event_state.json"),
        };
        (Self { api, dir }, install)
    }

    fn screenshots(&self) -> u32 {
        let state = self.api.state();
        state
            .batch_uploads
            .iter()
            .map(|c| c.batch.screenshot_count)
            .sum()
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        // The daemon writes files only, no folders.
        for entry in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
        let _ = std::fs::remove_dir(&self.dir);
    }
}

#[test]
fn sleep_and_reboot_move_the_clocks_together() {
    let machine = Machine::new(DAY);
    let (_fake, install) = Fake::new("clocks");
    let mut device = LinuxDevice::new(machine.clone(), install);
    let hooks = LinuxHooks(machine.clone());
    let boot = hooks.get_boot_clock_ms().unwrap();
    let awake = hooks.get_monotonic_clock_ms().unwrap();
    let login = hooks.get_last_login_utc_ms().unwrap();
    assert_eq!(hooks.get_last_logout_utc_ms().unwrap(), None);

    device.sleep(HOUR);
    assert_eq!(hooks.get_boot_clock_ms().unwrap(), boot + 3_600_000);
    assert_eq!(hooks.get_monotonic_clock_ms().unwrap(), awake);

    let before_reboot = machine.now_ms();
    device.reboot();
    assert_eq!(hooks.get_boot_clock_ms().unwrap(), boot);
    assert_eq!(hooks.get_monotonic_clock_ms().unwrap(), awake);
    assert!(hooks.get_last_login_utc_ms().unwrap() > login);
    assert_eq!(hooks.get_last_logout_utc_ms().unwrap(), Some(before_reboot));
}

#[test]
fn linux_runs_on_its_own_but_captures_nothing_while_locked() {
    let (fake, install) = Fake::new("linux-locked");
    let mut device = LinuxDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.leave_for(HOUR);
    let unlocked = fake.screenshots();
    assert!(unlocked > 0);

    device.machine().show([255, 0, 0], [0, 0, 255]);
    device.lock_for(HOUR);
    assert_eq!(fake.screenshots(), unlocked);
}

#[test]
fn linux_comes_back_from_a_crash_and_a_reboot_by_itself() {
    let (fake, install) = Fake::new("linux-restart");
    let mut device = LinuxDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    type Restart = fn(&mut LinuxDevice<MockApiClient>);
    let restarts: [(Restart, [u8; 3]); 2] = [
        (LinuxDevice::crash, [255, 0, 0]),
        (LinuxDevice::reboot, [0, 255, 0]),
    ];
    for (restart, color) in restarts {
        let before = fake.screenshots();
        restart(&mut device);
        // A new picture, since an unchanged screen is not sent again.
        device.machine().show(color, [0, 0, 255]);
        device.leave_for(HOUR);
        assert!(fake.screenshots() > before);
    }
}

#[test]
fn ios_runs_only_while_safari_is_in_use() {
    let (fake, install) = Fake::new("ios-safari");
    let mut device = IosDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.leave_for(HOUR);
    assert_eq!((device.processes(), fake.screenshots()), ((true, false), 0));

    device.use_for(HOUR);
    assert_eq!(device.processes(), (true, true));
    assert!(fake.screenshots() > 0);

    device.reboot();
    assert_eq!(device.processes(), (false, false));
}

#[test]
fn ios_extension_does_nothing_while_the_app_is_paused() {
    let (fake, install) = Fake::new("ios-paused");
    let mut device = IosDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.stop().unwrap();
    device.reboot();
    device.use_for(HOUR);
    assert_eq!(device.processes(), (false, false));
    assert_eq!(fake.screenshots(), 0);
}

#[test]
fn android_retries_a_screenshot_taken_too_soon_and_reports_no_logout() {
    let machine = Machine::new(DAY);
    let (_fake, install) = Fake::new("android-hooks");
    let mut device = AndroidDevice::new(machine.clone(), install);
    let first = machine.now_ms();
    let hooks = device.hooks();
    hooks.take_screenshot().unwrap();
    assert_eq!(machine.now_ms(), first);
    hooks.take_screenshot().unwrap();
    assert_eq!(machine.now_ms(), first + 1_000);

    // The login time is the boot itself, and there is never a logout.
    let boot_ms = hooks.get_boot_clock_ms().unwrap();
    assert_eq!(
        hooks.get_last_login_utc_ms().unwrap(),
        Some(machine.now_ms() - 1_000 - (boot_ms - 1_000))
    );
    device.reboot();
    assert_eq!(device.hooks().get_last_logout_utc_ms().unwrap(), None);
}

#[test]
fn android_confirms_a_protected_window_before_reporting_it() {
    let machine = Machine::new(DAY);
    let (_fake, install) = Fake::new("android-protected");
    let mut device = AndroidDevice::new(machine.clone(), install);
    for browser in [true, false] {
        device.protect(Some(browser));
        let before = machine.now_ms();
        let error = device.hooks().take_screenshot().unwrap_err();
        assert!(
            matches!(error, CoreError::ProtectedScreen { browser: seen } if seen == browser),
            "{error}"
        );
        assert!(machine.now_ms() >= before + 8_000);
    }
    device.protect(None);
    device.hooks().take_screenshot().unwrap();
}

#[test]
fn android_stops_when_accessibility_is_turned_off_and_boots_by_itself() {
    let (fake, install) = Fake::new("android-accessibility");
    let mut device = AndroidDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.leave_for(HOUR);
    let before = fake.screenshots();
    assert!(before > 0);

    device.revoke().unwrap();
    assert!(device.status().unwrap().monitoring_stopped);
    device.reboot();
    device.leave_for(HOUR);
    assert_eq!(fake.screenshots(), before);

    device.restore().unwrap();
    device.machine().show([255, 0, 0], [0, 0, 255]);
    device.leave_for(HOUR);
    assert!(!device.status().unwrap().monitoring_stopped);
    assert!(fake.screenshots() > before);

    let before = fake.screenshots();
    device.reboot();
    device.machine().show([0, 255, 0], [0, 0, 255]);
    device.leave_for(HOUR);
    assert!(fake.screenshots() > before);
}

#[test]
fn macos_daemon_is_kept_alive_until_the_app_is_quit() {
    let (fake, install) = Fake::new("macos-quit");
    let mut device = MacDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.kill().unwrap();
    assert!(device.daemon_running());

    device.stop().unwrap();
    device.kill().unwrap();
    assert!(!device.daemon_running());
    let quit = fake.screenshots();
    device.leave_for(HOUR);
    assert_eq!(fake.screenshots(), quit);

    // The login item opens the app, which starts the daemon, still paused.
    device.reboot();
    assert!(device.daemon_running());
    assert!(device.status().unwrap().monitoring_stopped);
}

#[test]
fn macos_without_screen_recording_fails_captures_and_keeps_running() {
    let (fake, install) = Fake::new("macos-permission");
    let mut device = MacDevice::new(Machine::new(DAY), install);
    device.sign_in("sam@example.com", "password").unwrap();
    device.revoke().unwrap();
    // The first screenshot was taken at sign-in.
    let before = fake.screenshots();
    device.machine().show([255, 0, 0], [0, 0, 255]);
    device.leave_for(HOUR);
    assert_eq!(fake.screenshots(), before);
    let status = device.status().unwrap();
    assert!(!status.monitoring_stopped);

    device.restore().unwrap();
    device.leave_for(HOUR);
    assert!(fake.screenshots() > before);
}

#[test]
fn macos_reads_login_and_logout_times_to_the_minute() {
    let (_fake, install) = Fake::new("macos-clocks");
    let mut device = MacDevice::new(Machine::new(DAY), install);
    device.sleep(Duration::from_secs(90));
    device.reboot();
    let hooks = device.hooks();
    for time in [
        hooks.get_last_login_utc_ms().unwrap(),
        hooks.get_last_logout_utc_ms().unwrap(),
    ] {
        assert_eq!(time.unwrap() % 60_000, 0);
    }
}

#[test]
fn windows_watchdog_restarts_the_app_until_the_person_exits() {
    let (fake, install) = Fake::new("windows-watchdog");
    let machine = Machine::new(DAY);
    let mut device = WindowsDevice::new(machine.clone(), install);
    device.sign_in("sam@example.com", "password").unwrap();
    let before = machine.now_ms();
    device.kill().unwrap();
    assert_eq!(device.app_and_watchdog(), (true, true));
    assert_eq!(machine.now_ms(), before + 60_000);

    device.stop().unwrap();
    assert_eq!(device.app_and_watchdog(), (false, false));
    device.kill().unwrap();
    assert_eq!(device.app_and_watchdog(), (false, false));
    let exited = fake.screenshots();
    device.leave_for(HOUR);
    assert_eq!(fake.screenshots(), exited);

    // The startup task opens the app at sign-in, still paused.
    device.reboot();
    assert_eq!(device.app_and_watchdog(), (true, true));
    assert!(device.status().unwrap().monitoring_stopped);
}

#[test]
fn an_os_without_a_permission_to_take_away_says_so() {
    let (_fake, install) = Fake::new("linux-revoke");
    let mut device = LinuxDevice::new(Machine::new(DAY), install);
    assert!(device.revoke().is_err());
}
