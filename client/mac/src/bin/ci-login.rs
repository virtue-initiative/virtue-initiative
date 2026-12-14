// CI-only helper: logs in over the daemon's IPC socket non-interactively.
//
// Unlike Linux's `virtue login`, macOS login normally happens through the SwiftUI
// app's one native request function (`virtue_mac_native_request` in
// `mac/rust/src/lib.rs`), which sends the same `Login` request (CORE-030) this
// binary does. There's no interactive terminal password prompt to work around
// here, so — unlike Linux's `ci-login.ts` — no pty tricks are needed.
//
// Usage:
//   ci-login --socket <path-to-daemon.sock> --email <email> --password <password> --device-name <name>

use std::path::PathBuf;
use std::process::ExitCode;

use clap::Parser;
use virtue_core::ipc::ClientController;
use virtue_core::{Reply, Request};

#[derive(Parser)]
struct Args {
    #[arg(long)]
    socket: PathBuf,
    #[arg(long)]
    email: String,
    #[arg(long)]
    password: String,
    #[arg(long = "device-name")]
    device_name: String,
}

fn main() -> ExitCode {
    let args = Args::parse();

    let mut client = match ClientController::connect(&args.socket) {
        Ok(client) => client,
        Err(err) => {
            eprintln!(
                "ci-login: failed to connect to daemon at {}: {err}",
                args.socket.display()
            );
            return ExitCode::FAILURE;
        }
    };

    let request = Request::Login {
        email: args.email,
        password: args.password.into(),
        device_name: Some(args.device_name),
        server: None,
        app_transaction_id: None,
    };
    match client.request(&request) {
        Ok(Reply::LoggedIn { device_id }) => {
            println!("ci-login: logged in, device_id={device_id}");
            ExitCode::SUCCESS
        }
        Ok(Reply::Error(error)) => {
            eprintln!("ci-login: login failed: {}", error.message);
            ExitCode::FAILURE
        }
        Ok(other) => {
            eprintln!("ci-login: login failed: unexpected reply {other:?}");
            ExitCode::FAILURE
        }
        Err(err) => {
            eprintln!("ci-login: login failed: {err}");
            ExitCode::FAILURE
        }
    }
}
