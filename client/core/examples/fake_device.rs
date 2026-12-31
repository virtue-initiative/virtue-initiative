//! One fake device, driven by JSON lines on stdin and answering one line each
//! on stdout, for `just e2e-fake` (TESTING.md).

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use virtue_core::api::HttpApiClient;
use virtue_core::testing::fake_os::ios::IosDevice;
use virtue_core::testing::fake_os::linux::LinuxDevice;
use virtue_core::testing::fake_os::{FakeDevice, Install, Machine};
use virtue_core::{Config, CoreResult};

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    SignIn { email: String, password: String },
    /// `detector_percent` is what the stand-in content detector says about the picture.
    Show {
        left: [u8; 3],
        right: [u8; 3],
        detector_percent: u8,
    },
    Use { minutes: u64 },
    Leave { minutes: u64 },
    Lock { minutes: u64 },
    Sleep { minutes: u64 },
    Hold { minutes: u64 },
    Reboot,
    Stop,
    Resume,
    Status,
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [os, api_url, state_dir, name, hours_ago] = args.as_slice() else {
        eprintln!(
            "usage: fake_device <ios|linux> <api url> <state dir> <device name> <hours ago>"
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
            // Screenshots come about 14 minutes apart, and each is sent at once.
            Duration::from_secs(20 * 60),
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
    let hours_ago: f64 = hours_ago.parse().expect("hours ago is a number");
    let machine = Machine::new(Duration::from_secs_f64(hours_ago * 60.0 * 60.0));
    let mut device: Box<dyn FakeDevice> = match os.as_str() {
        "linux" => Box::new(LinuxDevice::new(
            machine,
            install(LinuxDevice::<HttpApiClient>::PLATFORM),
        )),
        "ios" => Box::new(IosDevice::new(
            machine,
            install(IosDevice::<HttpApiClient>::PLATFORM),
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
        Command::Show {
            left,
            right,
            detector_percent,
        } => device
            .machine()
            .show_scored(left, right, f32::from(detector_percent) / 100.0),
        Command::Use { minutes: n } => device.use_for(minutes(n)),
        Command::Leave { minutes: n } => device.leave_for(minutes(n)),
        Command::Lock { minutes: n } => device.lock_for(minutes(n)),
        Command::Sleep { minutes: n } => device.sleep(minutes(n)),
        Command::Hold { minutes: n } => device.hold_for(minutes(n)),
        Command::Reboot => device.reboot(),
        Command::Stop => device.stop()?,
        Command::Resume => device.resume()?,
        Command::Status => return Ok(json!({ "status": device.status()? })),
    }
    Ok(json!({ "now_ms": device.machine().now_ms() }))
}
