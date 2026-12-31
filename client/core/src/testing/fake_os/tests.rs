//! NO-SPEC: self-tests of the fake operating systems. They check that each
//! fake behaves like its OS, not what the product should do.

use std::path::PathBuf;
use std::time::Duration;

use super::ios::IosDevice;
use super::linux::{LinuxDevice, LinuxHooks};
use super::{FakeDevice, Install, Machine};
use crate::config::Config;
use crate::platform::LifecycleHooks;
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
