// CI-only helper: drives an end-to-end login/capture/batch cycle in-process.
//
// Unlike Linux (`virtue login` CLI) and macOS (a daemon binary + a
// `virtue-mac-ci-login` helper talking to it over an IPC socket), the
// Windows client has no standalone daemon process or CLI at all --
// `virtue_windows` is purely a cdylib the WinUI app loads via P/Invoke (see
// `RustInteropClient.cs`), and monitoring/login both happen as in-process
// calls against a background thread that same process spawns
// (`resident_monitor::start_monitoring`, then a `Login` request through
// `resident_monitor::request`).
//
// This binary reproduces exactly what the WinUI app's `SessionViewModel`
// does at startup -- start monitoring (see `SessionViewModel.InitializeAsync`)
// -- then signs in with a password, which the core still takes though the app
// signs in through the browser (CLIENT-004), then blocks for a
// fixed run window so the monitor's background thread can actually
// capture/hash/batch/upload before the process exits (which would
// otherwise kill that thread immediately).
//
// The API base URL and capture/batch intervals are compile-time constants
// baked into the `virtue_windows` lib this binary links (see
// `client/core/build.rs` and repo-root `.env`) -- set them via env vars (or
// `.env`) on the `cargo build` invocation, not via CLI flags here.
//
// Usage:
//   virtue-windows-ci-runner --email <email> --password <password>
//     --device-name <name> --run-duration-seconds N
//
// Respects the PROGRAMDATA environment variable for isolation, as an unpackaged
// run of the product code does (`ClientPaths::discover`).

use std::process::ExitCode;
use std::thread;
use std::time::Duration;

use clap::Parser;

use virtue_core::{Reply, Request};
use virtue_windows::config::ClientPaths;
use virtue_windows::resident_monitor;

#[derive(Parser)]
struct Args {
    #[arg(long)]
    email: String,
    #[arg(long)]
    password: String,
    #[arg(long = "device-name")]
    device_name: String,
    #[arg(long)]
    run_duration_seconds: u64,
}

fn main() -> ExitCode {
    let args = Args::parse();

    if let Err(err) = ClientPaths::discover().and_then(|paths| paths.ensure_dirs()) {
        eprintln!("ci-runner: failed to resolve client paths: {err:#}");
        return ExitCode::FAILURE;
    }

    if let Err(err) = resident_monitor::start_monitoring() {
        eprintln!("ci-runner: failed to start monitoring: {err:#}");
        return ExitCode::FAILURE;
    }

    let login = Request::Login {
        email: args.email,
        password: args.password.into(),
        device_name: Some(args.device_name),
        server: None,
        app_transaction_id: None,
    };
    match resident_monitor::request(login) {
        Reply::LoggedIn { device_id } => println!("ci-runner: logged in, device_id={device_id}"),
        other => {
            eprintln!("ci-runner: login failed: {other:?}");
            return ExitCode::FAILURE;
        }
    }

    println!(
        "ci-runner: running for {}s to allow capture/batch/hash activity",
        args.run_duration_seconds
    );
    thread::sleep(Duration::from_secs(args.run_duration_seconds));

    if let Err(err) = resident_monitor::stop_monitoring() {
        eprintln!("ci-runner: failed to stop monitoring cleanly: {err:#}");
    }

    ExitCode::SUCCESS
}
