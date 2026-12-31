//! One fake device, driven by JSON lines on stdin and answering one line each
//! on stdout, for `just e2e-fake` (TESTING.md).

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use virtue_core::api::HttpApiClient;
use virtue_core::testing::fake_os::android::AndroidDevice;
use virtue_core::testing::fake_os::ios::IosDevice;
use virtue_core::testing::fake_os::linux::LinuxDevice;
use virtue_core::testing::fake_os::macos::MacDevice;
use virtue_core::testing::fake_os::windows::WindowsDevice;
use virtue_core::testing::fake_os::{FakeDevice, Install, Machine};
use virtue_core::{Config, CoreResult};

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    SignIn { email: String, password: String },
    Show { left: [u8; 3], right: [u8; 3] },
    Use { minutes: u64 },
    Leave { minutes: u64 },
    Lock { minutes: u64 },
    Sleep { minutes: u64 },
    Reboot,
    Stop,
    Resume,
    Status,
    Kill,
    Revoke,
    Restore,
}

/// Far enough back for any story, and recent enough for the server.
const STARTS_AGO: Duration = Duration::from_secs(24 * 60 * 60);

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [os, api_url, state_dir, name] = args.as_slice() else {
        eprintln!(
            "usage: fake_device <android|ios|linux|macos|windows> <api url> <state dir> <device name>"
        );
        std::process::exit(2);
    };
    let state_dir = PathBuf::from(state_dir);
    let config = |platform: &str| {
        Config::new(
            api_url,
            name,
            platform,
            state_dir.clone(),
            // Screenshots come about 14 minutes apart, and each is sent at
            // once. On macOS they come 5 and a half minutes apart, so that five
            // can fail within the half hour that alerts partners (CORE-006).
            // Not everywhere, since reading the log costs more for each one.
            Duration::from_secs(if platform == "macos" { 8 * 60 } else { 20 * 60 }),
            Duration::from_secs(60),
        )
    };
    let install = |platform: &str| {
        let config = config(platform);
        Install {
            api: HttpApiClient::new(&config).expect("an HTTP client"),
            config,
            state_path: state_dir.join("event_state.json"),
        }
    };
    let machine = Machine::new(STARTS_AGO);
    let mut device: Box<dyn FakeDevice> = match os.as_str() {
        "linux" => Box::new(LinuxDevice::new(
            machine,
            install(LinuxDevice::<HttpApiClient>::PLATFORM),
        )),
        "ios" => Box::new(IosDevice::new(
            machine,
            install(IosDevice::<HttpApiClient>::PLATFORM),
        )),
        "android" => Box::new(AndroidDevice::new(
            machine,
            install(AndroidDevice::<HttpApiClient>::PLATFORM),
        )),
        "macos" => Box::new(MacDevice::new(
            machine,
            install(MacDevice::<HttpApiClient>::PLATFORM),
        )),
        "windows" => Box::new(WindowsDevice::new(
            machine,
            install(WindowsDevice::<HttpApiClient>::PLATFORM),
        )),
        other => panic!("no fake OS called {other}"),
    };

    let mut stdout = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("stdin is text");
        let reply = serde_json::from_str(&line)
            .map_err(|err| err.to_string())
            .and_then(|command| run(device.as_mut(), command).map_err(|err| err.to_string()))
            .unwrap_or_else(|error| json!({ "error": error }));
        writeln!(stdout, "{reply}").expect("stdout is open");
        stdout.flush().expect("stdout is open");
    }
}

fn run(device: &mut dyn FakeDevice, command: Command) -> CoreResult<Value> {
    let minutes = |n: u64| Duration::from_secs(n * 60);
    match command {
        Command::SignIn { email, password } => device.sign_in(&email, &password)?,
        Command::Show { left, right } => device.machine().show(left, right),
        Command::Use { minutes: n } => device.use_for(minutes(n)),
        Command::Leave { minutes: n } => device.leave_for(minutes(n)),
        Command::Lock { minutes: n } => device.lock_for(minutes(n)),
        Command::Sleep { minutes: n } => device.sleep(minutes(n)),
        Command::Reboot => device.reboot(),
        Command::Stop => device.stop()?,
        Command::Resume => device.resume()?,
        Command::Kill => device.kill()?,
        Command::Revoke => device.revoke()?,
        Command::Restore => device.restore()?,
        Command::Status => return Ok(json!({ "status": device.status()? })),
    }
    Ok(json!({ "now_ms": device.machine().now_ms() }))
}
