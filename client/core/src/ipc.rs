//! Cross-process daemon IPC (Linux/macOS only).
//!
//! Windows, Android and iOS hold their `Daemon` in the app's own process.
//! Linux and macOS run their CLI, tray and app as separate processes from
//! the resident daemon, so this file carries the core's requests and replies
//! (`request.rs`, CORE-030) between them: one JSON line per request and one
//! per reply, over a Unix socket (CORE-025).
//!
//! Each connection is served on its own thread, so a slow request such as a
//! sign-in never holds up another caller's status. No locking is needed for
//! that: every change goes through the daemon's request channel to the loop
//! thread, and `status` reads the last snapshot under its own lock.
//!
//! This module gates itself rather than being gated at its `mod` declaration,
//! so `target_os` lives in exactly one file: everything platform-conditional
//! about the client is the existence of this transport.

#![cfg(any(target_os = "linux", target_os = "macos"))]

use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::api::ApiTransport;
use crate::daemon::Daemon;
use crate::error::{CoreError, CoreResult};
use crate::model::ServiceStatus;
use crate::module::upload::Upload;
use crate::platform::PlatformHooks;
use crate::request::{self, ErrorCode, Reply, Request, SavedState};

/// How long a caller waits for a reply before giving up (CORE-025). Longer
/// than any request takes: `ForceCapture` waits up to 30 s for the loop and
/// 20 s more for the upload.
const REPLY_TIMEOUT: Duration = Duration::from_secs(120);

// ── Server ────────────────────────────────────────────────────────────────

/// Listen at `sock_path` for the lifetime of the process, serving each
/// connection on its own thread. Logs and returns on bind failure.
pub fn spawn_server<P, A>(sock_path: PathBuf, daemon: Arc<Daemon<P, A>>)
where
    P: PlatformHooks,
    A: ApiTransport + Send + Sync + 'static,
{
    let _ = std::fs::remove_file(&sock_path);
    let listener = match UnixListener::bind(&sock_path) {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!(
                error = %err,
                path = %sock_path.display(),
                "daemon: failed to bind IPC listener"
            );
            return;
        }
    };

    thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => {
                    let daemon = Arc::clone(&daemon);
                    thread::spawn(move || serve_connection(stream, &daemon));
                }
                Err(err) => tracing::error!(error = %err, "daemon: ipc accept error"),
            }
        }
    });
}

fn serve_connection<P, A>(stream: UnixStream, daemon: &Daemon<P, A>)
where
    P: PlatformHooks,
    A: ApiTransport + Send + Sync + 'static,
{
    let Ok(mut writer) = stream.try_clone() else {
        tracing::error!("daemon: ipc failed to clone connection for writing");
        return;
    };
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break, // EOF: peer disconnected
            Ok(_) => {}
            Err(err) => {
                tracing::warn!(error = %err, "daemon: ipc read error");
                break;
            }
        }
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            continue;
        }
        let reply = request::handle_json(trimmed, |request| daemon.handle(request));
        if write_line(&mut writer, &reply).is_err() {
            break;
        }
    }
}

fn write_line(writer: &mut impl Write, json: &str) -> std::io::Result<()> {
    writer.write_all(json.as_bytes())?;
    writer.write_all(b"\n")?;
    writer.flush()
}

// ── Client ────────────────────────────────────────────────────────────────

/// Sends `request` to the daemon at `sock`, or, when no daemon is running
/// there, answers it from the saved state (CORE-030). Every outcome is a
/// [`Reply`]: a failure to reach the daemon is an `Error` reply too.
pub fn request<A: ApiTransport>(
    sock: &Path,
    request: Request,
    saved: impl FnOnce() -> CoreResult<SavedState<A>>,
) -> Reply {
    let result = ClientController::connect(sock).and_then(|mut client| client.request(&request));
    match result {
        Ok(reply) => reply,
        Err(err) if is_not_running(&err) => match saved() {
            Ok(saved) => saved.handle(request),
            Err(err) => Reply::error(ErrorCode::Failed, err.to_string()),
        },
        Err(err) => Reply::error(ErrorCode::Failed, err.to_string()),
    }
}

fn is_not_running(err: &CoreError) -> bool {
    matches!(err, CoreError::Ipc(message) if message == NOT_RUNNING)
}

const NOT_RUNNING: &str = "daemon is not running";

fn connect_error(err: std::io::Error) -> CoreError {
    if matches!(
        err.kind(),
        ErrorKind::NotFound | ErrorKind::ConnectionRefused
    ) {
        CoreError::Ipc(NOT_RUNNING.to_string())
    } else {
        CoreError::Io(err)
    }
}

/// One connection to the resident daemon, used by the CLI, tray and app.
pub struct ClientController {
    reader: BufReader<UnixStream>,
    writer: UnixStream,
}

impl ClientController {
    /// Connect to the daemon listening at `path`.
    pub fn connect(path: &Path) -> CoreResult<Self> {
        Self::connect_with_timeout(path, REPLY_TIMEOUT)
    }

    fn connect_with_timeout(path: &Path, timeout: Duration) -> CoreResult<Self> {
        let stream = UnixStream::connect(path).map_err(connect_error)?;
        stream.set_read_timeout(Some(timeout))?;
        let reader_stream = stream.try_clone()?;
        Ok(Self {
            reader: BufReader::new(reader_stream),
            writer: stream,
        })
    }

    /// Sends `request` and blocks for its reply. An `Err` means the exchange
    /// itself failed; a request the daemon refused is an `Ok(Reply::Error)`.
    pub fn request(&mut self, request: &Request) -> CoreResult<Reply> {
        let json = serde_json::to_string(request)?;
        write_line(&mut self.writer, &json)?;

        let mut line = String::new();
        match self.reader.read_line(&mut line) {
            Ok(0) => return Err(CoreError::Ipc("connection to daemon closed".to_string())),
            Ok(_) => {}
            Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                return Err(CoreError::Ipc(
                    "the Virtue background service did not answer".to_string(),
                ));
            }
            Err(err) => return Err(err.into()),
        }
        // A daemon of another version, still running after an upgrade, can
        // answer in a shape this one does not know (CORE-025).
        serde_json::from_str(line.trim_end()).map_err(|_| {
            CoreError::Ipc(
                "the Virtue background service is a different version. Restart Virtue to finish \
                 updating."
                    .to_string(),
            )
        })
    }

    // The methods below are the macOS app's older calls, kept on top of
    // `request` until it moves to requests itself.

    /// Returns the device ID. `server` is a server address the user chose
    /// (CORE-028), or `None` for the build's default.
    pub fn login(
        &mut self,
        email: &str,
        password: &str,
        device_name: Option<&str>,
        server: Option<&str>,
    ) -> CoreResult<String> {
        match self.request(&Request::Login {
            email: email.into(),
            password: password.into(),
            device_name: device_name.map(String::from),
            server: server.map(String::from),
        })? {
            Reply::LoggedIn { device_id } => Ok(device_id),
            other => Err(unexpected(other, "login")),
        }
    }

    pub fn logout(&mut self) -> CoreResult<()> {
        self.expect_ack(&Request::Logout, "logout")
    }

    pub fn get_status(&mut self) -> CoreResult<ServiceStatus> {
        match self.request(&Request::Status)? {
            Reply::Status { status } => Ok(*status),
            other => Err(unexpected(other, "status")),
        }
    }

    pub fn request_user_stop(&mut self, source: &str) -> CoreResult<()> {
        let request = Request::NoteUserStop {
            source: source.into(),
        };
        self.expect_ack(&request, "user stop")
    }

    pub fn queue_upload(&mut self, upload: Upload) -> CoreResult<()> {
        self.expect_ack(&Request::QueueUpload { upload }, "queue upload")
    }

    pub fn flush_batch_now(&mut self) -> CoreResult<()> {
        self.expect_ack(&Request::FlushBatchNow, "flush")
    }

    fn expect_ack(&mut self, request: &Request, what: &str) -> CoreResult<()> {
        match self.request(request)? {
            Reply::Ack => Ok(()),
            other => Err(unexpected(other, what)),
        }
    }
}

/// An error reply as the error it reports, with `<what> failed` in place of
/// an empty message (CORE-025).
fn unexpected(reply: Reply, what: &str) -> CoreError {
    match reply {
        Reply::Error(error) if error.message.is_empty() => {
            CoreError::Remote(format!("{what} failed"))
        }
        Reply::Error(error) => CoreError::Remote(error.message),
        _ => CoreError::Ipc(format!("unexpected reply to {what}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::testing::{MockApiClient, TestPlatformHooks};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Instant;

    type TestDaemon = Daemon<TestPlatformHooks, MockApiClient>;

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn scratch_path(prefix: &str, suffix: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "virtue-ipc-test-{prefix}-{}-{}{suffix}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn test_sock_path(name: &str) -> PathBuf {
        scratch_path(name, ".sock")
    }

    fn test_daemon() -> Arc<TestDaemon> {
        let state_dir = scratch_path("state", "");
        let config = Config::new(
            "https://ipc-test.invalid",
            "test-device",
            "test-platform",
            state_dir.clone(),
            Duration::from_secs(60),
            Duration::from_secs(60),
        );
        Arc::new(
            Daemon::new(
                config,
                TestPlatformHooks::new(),
                MockApiClient::new(),
                state_dir.join("event_state.json"),
            )
            .expect("daemon must construct"),
        )
    }

    /// A daemon serving `sock`, with no loop running: requests that need the
    /// loop wait for it until they time out.
    fn spawn_test_daemon(sock: &Path) -> Arc<TestDaemon> {
        let daemon = test_daemon();
        spawn_server(sock.to_path_buf(), Arc::clone(&daemon));
        // Give the server thread a moment to bind before the client connects.
        thread::sleep(Duration::from_millis(50));
        daemon
    }

    /// Writes raw lines to `sock` and reads one reply line per line written.
    fn raw_exchange(sock: &Path, lines: &[&str]) -> Vec<Reply> {
        let stream = UnixStream::connect(sock).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut writer = stream.try_clone().unwrap();
        let mut reader = BufReader::new(stream);
        lines
            .iter()
            .map(|line| {
                write_line(&mut writer, line).unwrap();
                let mut reply = String::new();
                reader.read_line(&mut reply).expect("a reply line");
                serde_json::from_str(reply.trim_end()).expect("a Reply")
            })
            .collect()
    }

    // CORE-025, CORE-010: status over IPC.
    #[test]
    fn status_round_trips_over_the_socket() {
        let sock = test_sock_path("status");
        let _daemon = spawn_test_daemon(&sock);

        let mut controller = ClientController::connect(&sock).expect("connect");
        let status = controller.get_status().expect("status");
        assert!(status.is_running);
        assert!(!status.is_authenticated);

        let _ = std::fs::remove_file(&sock);
    }

    // CORE-030, CORE-021: ForceCapture replies with what became of the
    // screenshot; signed out, none is taken.
    #[test]
    fn force_capture_replies_with_its_outcome() {
        let sock = test_sock_path("force-capture");
        let daemon = spawn_test_daemon(&sock);
        let loop_daemon = Arc::clone(&daemon);
        let loop_thread = thread::spawn(move || loop_daemon.run_forever());

        let mut controller = ClientController::connect(&sock).expect("connect");
        match controller.request(&Request::ForceCapture).expect("reply") {
            Reply::Captured { outcome, message } => {
                assert_eq!(outcome, "not_captured");
                assert!(message.starts_with("No screenshot was taken"), "{message}");
            }
            other => panic!("expected Captured, got {other:?}"),
        }

        daemon.request_stop();
        loop_thread.join().unwrap();
        let _ = std::fs::remove_file(&sock);
    }

    // CORE-030, CORE-025: a request the daemon cannot decode gets an
    // `unknown_request` error rather than no reply, and the connection stays
    // usable.
    #[test]
    fn an_unknown_request_gets_an_error_reply() {
        let sock = test_sock_path("unknown");
        let _daemon = spawn_test_daemon(&sock);

        let replies = raw_exchange(
            &sock,
            &[r#"{"Frobnicate":{"level":11}}"#, "not json", r#""Status""#],
        );
        for reply in &replies[..2] {
            match reply {
                Reply::Error(error) => assert_eq!(error.code, ErrorCode::UnknownRequest),
                other => panic!("expected an error, got {other:?}"),
            }
        }
        assert!(matches!(replies[2], Reply::Status { .. }));

        let _ = std::fs::remove_file(&sock);
    }

    // CORE-025: one client's slow request does not hold up another's status.
    #[test]
    fn status_answers_while_another_connection_waits() {
        let sock = test_sock_path("concurrent");
        // No loop runs, so a sign-in waits out the daemon's whole request
        // timeout: the slowest request there is.
        let _daemon = spawn_test_daemon(&sock);

        let slow_sock = sock.clone();
        thread::spawn(move || {
            let mut slow = ClientController::connect(&slow_sock).expect("connect slow");
            let _ = slow.login("user@example.com", "password", None, None);
        });
        thread::sleep(Duration::from_millis(100));

        let started = Instant::now();
        let mut fast = ClientController::connect(&sock).expect("connect fast");
        assert!(fast.get_status().is_ok());
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "status waited {:?} behind the sign-in",
            started.elapsed()
        );

        let _ = std::fs::remove_file(&sock);
    }

    // CORE-025: cross-process IPC.
    #[test]
    fn a_second_client_is_served_after_the_first_disconnects() {
        let sock = test_sock_path("single-client");
        let _daemon = spawn_test_daemon(&sock);

        let mut first = ClientController::connect(&sock).expect("connect first");
        assert!(first.get_status().is_ok());
        drop(first);

        let mut second = ClientController::connect(&sock).expect("connect second");
        assert!(second.get_status().is_ok());

        let _ = std::fs::remove_file(&sock);
    }

    // CORE-030: with no daemon at the socket, `Status` is answered from the
    // saved state and anything else fails with `not_running`.
    #[test]
    fn with_no_daemon_the_caller_answers_from_the_saved_state() {
        let sock = test_sock_path("no-daemon");
        let state_dir = scratch_path("saved", "");
        let saved = || {
            Ok(SavedState {
                config: Config::new(
                    "https://ipc-test.invalid",
                    "test-device",
                    "test-platform",
                    state_dir.clone(),
                    Duration::from_secs(60),
                    Duration::from_secs(60),
                ),
                state_path: state_dir.join("event_state.json"),
                api: MockApiClient::new(),
                report: Arc::new(crate::platform::NoReportHooks),
            })
        };

        match request(&sock, Request::Status, saved) {
            Reply::Status { status } => assert!(!status.is_running),
            other => panic!("expected Status, got {other:?}"),
        }
        match request(&sock, Request::Logout, saved) {
            Reply::Error(error) => assert_eq!(error.code, ErrorCode::NotRunning),
            other => panic!("expected not_running, got {other:?}"),
        }
    }

    /// A hand-rolled daemon-side stub (not a real `Daemon`) that answers one
    /// request with `reply`, written as is, or never answers when it is
    /// `None`.
    fn spawn_stub(sock: &Path, reply: Option<String>) {
        let _ = std::fs::remove_file(sock);
        let listener = UnixListener::bind(sock).expect("bind");
        thread::spawn(move || {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut writer = stream;
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            if let Some(reply) = reply {
                let _ = write_line(&mut writer, &reply);
            }
            // Keep the connection open long enough for the client to read.
            thread::sleep(Duration::from_secs(2));
        });
        thread::sleep(Duration::from_millis(50));
    }

    fn empty_error() -> Option<String> {
        Some(Reply::error(ErrorCode::Failed, "").to_json())
    }

    // CORE-025: cross-process IPC.
    #[test]
    fn empty_login_error_becomes_default_remote_message() {
        let sock = test_sock_path("login-empty-error");
        spawn_stub(&sock, empty_error());

        let mut controller = ClientController::connect(&sock).expect("connect");
        let err = controller
            .login("user@example.com", "password", None, None)
            .expect_err("login should fail");

        match err {
            CoreError::Remote(message) => assert_eq!(message, "login failed"),
            other => panic!("expected CoreError::Remote, got {other:?}"),
        }
        let _ = std::fs::remove_file(&sock);
    }

    // CORE-025: cross-process IPC.
    #[test]
    fn empty_logout_error_becomes_default_remote_message() {
        let sock = test_sock_path("logout-empty-error");
        spawn_stub(&sock, empty_error());

        let mut controller = ClientController::connect(&sock).expect("connect");
        let err = controller.logout().expect_err("logout should fail");

        match err {
            CoreError::Remote(message) => assert_eq!(message, "logout failed"),
            other => panic!("expected CoreError::Remote, got {other:?}"),
        }
        let _ = std::fs::remove_file(&sock);
    }

    // CORE-025: a reply from a daemon of another version, such as the
    // `LoginResult` daemons sent before CORE-030, says to restart Virtue.
    #[test]
    fn a_reply_in_an_unknown_shape_says_to_restart() {
        let sock = test_sock_path("old-daemon");
        let old_reply = r#"{"LoginResult":{"success":true,"error":null,"device_id":"d"}}"#;
        spawn_stub(&sock, Some(old_reply.to_string()));

        let mut controller = ClientController::connect(&sock).expect("connect");
        let err = controller
            .login("user@example.com", "password", None, None)
            .expect_err("an unknown reply should fail");
        assert!(err.to_string().contains("Restart Virtue"), "{err}");
        let _ = std::fs::remove_file(&sock);
    }

    // CORE-025: a caller stops waiting for a daemon that never answers.
    #[test]
    fn a_caller_stops_waiting_for_a_daemon_that_never_answers() {
        let sock = test_sock_path("silent");
        spawn_stub(&sock, None);

        let mut controller =
            ClientController::connect_with_timeout(&sock, Duration::from_millis(200))
                .expect("connect");
        let started = Instant::now();
        assert!(controller.request(&Request::NoteUserStart).is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
        let _ = std::fs::remove_file(&sock);
    }
}
