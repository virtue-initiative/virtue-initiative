//! The one request and reply API every app uses to reach the core
//! (CORE-030).
//!
//! An app builds a [`Request`], the core answers with a [`Reply`], and both
//! travel as the same JSON everywhere: one line each over the Linux and
//! macOS socket (`ipc.rs`), or through a platform's single native function.
//! [`Daemon::handle`] answers while a daemon is running. When it is not,
//! the caller answers `Status` and `ReportIssue` itself from the saved state
//! with [`SavedState::handle`].
//!
//! Setting the core up, and starting and stopping its loop, are not
//! requests: they concern the process the core runs in, so each platform
//! keeps them as native calls.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::api::{ApiTransport, BugReportRequest, DeviceLink, LINK_PENDING, SignIn};
use crate::build_info::BUILD_LABEL;
use crate::config::Config;
use crate::daemon::{Daemon, DaemonRequest, DaemonState};
use crate::error::{CoreError, CoreResult, ErrorCode};
use crate::force_capture;
use crate::logging::log_attachment;
use crate::model::{DeviceCredentials, Redacted, ServiceStatus};
use crate::module::upload::Upload;
use crate::module::{auth, status};
use crate::platform::{PlatformHooks, ReportHooks};
use crate::state::read_state;

/// The version of the requests and replies this core speaks, sent in every
/// status (CORE-030). It goes up by one whenever a request or reply is added
/// or changed, so an app can tell what the daemon it talks to understands.
pub const PROTOCOL_VERSION: u32 = 5;

/// Something an app asks of the core.
///
/// The names and fields of the requests the socket carried before CORE-030
/// (`Login`, `Logout`, `Status`, `NoteUserStop`, `QueueUpload`,
/// `FlushBatchNow`, `ForceCapture`) are kept exactly, so an app and a daemon
/// from either side of an upgrade still understand each other. A field added
/// later must be optional.
#[derive(Debug, Serialize, Deserialize)]
pub enum Request {
    /// CORE-008.
    Login {
        email: String,
        /// `Redacted`, so logging the request never shows it.
        password: Redacted<String>,
        device_name: Option<String>,
        /// CORE-028; `None` for the build's default server.
        server: Option<String>,
        /// The App Store app transaction ID, which only an App Store client
        /// has (CORE-008). Absent from requests older apps send.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_transaction_id: Option<String>,
    },
    /// CORE-036. Changes nothing, so it needs no loop.
    StartLink {
        #[serde(default)]
        device_name: Option<String>,
        /// CORE-028; `None` for the build's default server.
        #[serde(default)]
        server: Option<String>,
    },
    /// CORE-036: `Login` with the link instead of a password.
    FinishLink {
        /// `Redacted`, so logging the request never shows it.
        device_code: Redacted<String>,
        #[serde(default)]
        device_name: Option<String>,
        #[serde(default)]
        server: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        app_transaction_id: Option<String>,
    },
    /// CORE-009.
    Logout,
    /// CORE-010.
    Status,
    /// CORE-011.
    NoteUserStop { source: String },
    /// CORE-022.
    NoteUserStart,
    /// CORE-012.
    QueueUpload { upload: Upload },
    /// CORE-013.
    FlushBatchNow,
    /// CORE-021. Replies once it knows what became of the screenshot.
    ForceCapture,
    /// API-042, with the platform's details and logs from [`ReportHooks`].
    ReportIssue {
        message: String,
        contact_email: Option<String>,
        #[serde(default)]
        include_logs: bool,
    },
}

impl Request {
    /// For logs: the variant alone, never its fields (a password, a
    /// screenshot).
    pub fn name(&self) -> &'static str {
        match self {
            Self::Login { .. } => "Login",
            Self::StartLink { .. } => "StartLink",
            Self::FinishLink { .. } => "FinishLink",
            Self::Logout => "Logout",
            Self::Status => "Status",
            Self::NoteUserStop { .. } => "NoteUserStop",
            Self::NoteUserStart => "NoteUserStart",
            Self::QueueUpload { .. } => "QueueUpload",
            Self::FlushBatchNow => "FlushBatchNow",
            Self::ForceCapture => "ForceCapture",
            Self::ReportIssue { .. } => "ReportIssue",
        }
    }
}

/// The core's answer to a [`Request`].
///
/// `Status` and `Ack` encode as the socket's replies did before CORE-030,
/// so the most common exchange (a status poll) still works across versions.
#[derive(Debug, Serialize, Deserialize)]
pub enum Reply {
    LoggedIn {
        device_id: String,
    },
    LinkStarted {
        link: DeviceLink,
    },
    Ack,
    /// Boxed: by far the largest payload, and an unboxed one would size
    /// every reply.
    Status {
        status: Box<ServiceStatus>,
    },
    Captured {
        /// `uploaded`, `not_captured`, `paused` or `pending`
        /// ([`force_capture::ForcedCaptureOutcome::code`]).
        outcome: String,
        /// The CLIENT-008 wording for `outcome`.
        message: String,
    },
    Error(ErrorReply),
}

/// A failed request (CORE-030), carrying the error as CORE-032 describes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorReply {
    /// For programs: one of the core's [`ErrorCode`]s, or the server's own
    /// code passed through (CORE-026), so it is a string.
    pub code: String,
    /// For a person: a full sentence, safe to show as is.
    pub message: String,
    /// For developers: logged, never shown as the message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}

impl ErrorReply {
    /// Whether this failed with the core's own `code`.
    pub fn is(&self, code: ErrorCode) -> bool {
        self.code == code.as_str()
    }
}

impl Reply {
    /// A failure the core describes with `message`.
    pub fn error(code: ErrorCode, message: impl Into<String>) -> Self {
        Self::Error(ErrorReply {
            code: code.as_str().to_string(),
            message: message.into(),
            details: None,
        })
    }

    /// A failure with the code's own sentence and `details` underneath, for
    /// an error whose text is for developers, such as a platform's setup
    /// failing.
    pub fn error_details(code: ErrorCode, details: impl Into<String>) -> Self {
        Self::failed(&CoreError::coded(code, details))
    }

    /// A request that failed with `err`.
    pub fn failed(err: &CoreError) -> Self {
        Self::Error(ErrorReply {
            code: err.code(),
            message: err.message(),
            details: err.details(),
        })
    }

    /// The error to log when the request failed. A link the user has not
    /// approved yet (CORE-036) is an `Error` too, but an app asks every few
    /// seconds and waiting is not a failure.
    pub fn failure(&self) -> Option<&ErrorReply> {
        match self {
            Self::Error(error) if error.code != LINK_PENDING => Some(error),
            _ => None,
        }
    }

    fn from_result(result: CoreResult<()>) -> Self {
        match result {
            Ok(()) => Self::Ack,
            Err(err) => Self::failed(&err),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("a Reply always serializes")
    }
}

/// Decodes one JSON request, answers it with `handle`, and encodes the
/// reply. A request that does not decode gets `unknown_request` (CORE-030),
/// so the caller is never left waiting.
pub fn handle_json(json: &str, handle: impl FnOnce(Request) -> Reply) -> String {
    let reply = match serde_json::from_str::<Request>(json) {
        Ok(request) => handle(request),
        Err(err) => {
            // serde's message can quote the input, which may hold a
            // password, so log where decoding failed and not what it said.
            tracing::warn!(
                kind = ?err.classify(),
                line = err.line(),
                column = err.column(),
                "could not decode a request"
            );
            Reply::error(
                ErrorCode::UnknownRequest,
                ErrorCode::UnknownRequest.message(),
            )
        }
    };
    reply.to_json()
}

impl<P: PlatformHooks, A: ApiTransport + Send + Sync + 'static> Daemon<P, A> {
    /// Answers one request (CORE-030) while `run_forever` runs on another
    /// thread. Blocks until the loop has applied it, except `Status` and
    /// `ReportIssue`, which need nothing from the loop.
    pub fn handle(&self, request: Request) -> Reply {
        self.handle_with(request, false)
    }

    /// [`Daemon::handle`] for a platform that drives the daemon with
    /// `tick_once` and has no loop running (CORE-015): a request the loop
    /// would apply is applied by one `tick_once` on this thread instead. A
    /// `ForceCapture` takes its screenshot and uploads its batch in that tick,
    /// so its reply needs no waiting (CORE-021).
    pub fn handle_once(&self, request: Request) -> Reply {
        self.handle_with(request, true)
    }

    fn handle_with(&self, request: Request, once: bool) -> Reply {
        tracing::debug!(request = request.name(), once, "handling request");
        match request {
            Request::Login {
                email,
                password,
                device_name,
                server,
                app_transaction_id,
            } => self.sign_in(
                SignIn::Password { email, password },
                device_name,
                server,
                app_transaction_id,
                once,
            ),
            Request::StartLink {
                device_name,
                server,
            } => match auth::start_link(
                &self.api,
                &self.config.device_name,
                &self.config.platform_name,
                device_name.as_deref(),
                server.as_deref().filter(|s| !s.trim().is_empty()),
            ) {
                Ok(link) => Reply::LinkStarted { link },
                Err(err) => Reply::failed(&err),
            },
            Request::FinishLink {
                device_code,
                device_name,
                server,
                app_transaction_id,
            } => self.sign_in(
                SignIn::Link { device_code },
                device_name,
                server,
                app_transaction_id,
                once,
            ),
            Request::Logout => {
                let build = |reply| DaemonRequest::Logout { reply };
                let result = if once {
                    self.call_once(build)
                } else {
                    self.call(build)
                };
                Reply::from_result(result.and_then(|r| r))
            }
            Request::Status => Reply::Status {
                status: Box::new(self.status()),
            },
            // CORE-011, CORE-022: fails when the stop or resume was not
            // recorded, leaving monitoring as it was.
            Request::NoteUserStop { source } => Reply::from_result(if once {
                self.note_user_stop_once(&source)
            } else {
                self.note_user_stop(&source)
            }),
            Request::NoteUserStart => Reply::from_result(if once {
                self.note_user_start_once()
            } else {
                self.note_user_start()
            }),
            Request::QueueUpload { upload } => Reply::from_result(
                self.send(once, |reply| DaemonRequest::QueueUpload { upload, reply }),
            ),
            Request::FlushBatchNow => {
                Reply::from_result(self.send(once, |reply| DaemonRequest::FlushBatchNow { reply }))
            }
            Request::ForceCapture => self.force_capture_and_wait(once),
            Request::ReportIssue {
                message,
                contact_email,
                include_logs,
            } => {
                let credentials = self
                    .state
                    .lock()
                    .expect("daemon state lock poisoned")
                    .auth
                    .device_credentials
                    .clone();
                report_issue(
                    &self.api,
                    &self.config.platform_name,
                    credentials.as_ref(),
                    &*self.report,
                    &message,
                    contact_email.as_deref(),
                    include_logs,
                )
            }
        }
    }

    /// Has the loop, or one `tick_once` when `once`, register this device
    /// (CORE-008, CORE-036).
    fn sign_in(
        &self,
        sign_in: SignIn,
        device_name: Option<String>,
        server: Option<String>,
        app_transaction_id: Option<String>,
        once: bool,
    ) -> Reply {
        let build = |reply| DaemonRequest::Login {
            sign_in,
            device_name,
            server,
            app_transaction_id,
            reply,
        };
        let result = if once {
            self.call_once(build)
        } else {
            self.call(build)
        };
        match result.and_then(|r| r) {
            Ok(device_id) => Reply::LoggedIn { device_id },
            Err(err) => Reply::failed(&err),
        }
    }

    /// Hands a request that replies with nothing to the loop, or to one
    /// `tick_once` when `once`.
    fn send(
        &self,
        once: bool,
        build: impl FnOnce(std::sync::mpsc::Sender<()>) -> DaemonRequest,
    ) -> CoreResult<()> {
        if once {
            self.call_once(build)
        } else {
            self.call(build)
        }
    }

    /// CORE-021, then waits for the batch holding the screenshot as CLIENT-008
    /// describes, so the reply says what actually happened. With `once`, the
    /// tick that applied the request already captured and uploaded, so there
    /// is nothing to wait for.
    fn force_capture_and_wait(&self, once: bool) -> Reply {
        let before = self.status();
        if let Err(err) = self.send(once, |reply| DaemonRequest::ForceCapture { reply }) {
            return Reply::failed(&err);
        }
        let timeout = if once {
            std::time::Duration::ZERO
        } else {
            force_capture::DEFAULT_UPLOAD_TIMEOUT
        };
        match force_capture::wait_for_upload(
            &before,
            timeout,
            force_capture::DEFAULT_POLL_INTERVAL,
            || Ok(self.status()),
            std::thread::sleep,
        ) {
            Ok(outcome) => Reply::Captured {
                outcome: outcome.code().to_string(),
                message: outcome.message().to_string(),
            },
            Err(err) => Reply::failed(&err),
        }
    }
}

/// Builds an API client from the configuration, for [`SavedState`].
pub type BuildApi<A> = Box<dyn Fn(&Config) -> CoreResult<A>>;

/// What a caller whose daemon is not running answers from (CORE-030):
/// `Status` and `ReportIssue` from the saved state, and `not_running` for the
/// rest.
pub struct SavedState<A: ApiTransport> {
    /// The same configuration the daemon is built with.
    pub config: Config,
    pub state_path: PathBuf,
    /// Builds the API client, which only `ReportIssue` needs, so a status
    /// poll while the daemon is down does not build one each time.
    pub api: BuildApi<A>,
    pub report: Arc<dyn ReportHooks>,
}

impl<A: ApiTransport> SavedState<A> {
    pub fn handle(&self, request: Request) -> Reply {
        match request {
            // Read without CORE-017's backup: this caller never writes the
            // file, and apps poll status every few seconds.
            Request::Status => {
                let state = read_state::<DaemonState>(&self.state_path);
                Reply::Status {
                    status: Box::new(status::build(&state, &self.config, false)),
                }
            }
            Request::ReportIssue {
                message,
                contact_email,
                include_logs,
            } => {
                // Attributed to the device when its credentials can be read,
                // and sent anonymously otherwise (CLIENT-016).
                let credentials = read_state::<DaemonState>(&self.state_path)
                    .auth
                    .device_credentials;
                let api = match (self.api)(&self.config) {
                    Ok(api) => api,
                    Err(err) => return Reply::failed(&err),
                };
                report_issue(
                    &api,
                    &self.config.platform_name,
                    credentials.as_ref(),
                    &*self.report,
                    &message,
                    contact_email.as_deref(),
                    include_logs,
                )
            }
            _ => not_running(),
        }
    }
}

/// The reply to a request that needs a daemon when none is running
/// (CLIENT-004 for Linux and macOS).
pub fn not_running() -> Reply {
    Reply::error(ErrorCode::NotRunning, ErrorCode::NotRunning.message())
}

/// CORE-030: the message for a report with nothing in it.
const BLANK_REPORT: &str = "Describe the issue before sending the report.";

fn report_issue<A: ApiTransport + ?Sized>(
    api: &A,
    platform: &str,
    credentials: Option<&DeviceCredentials>,
    hooks: &dyn ReportHooks,
    message: &str,
    contact_email: Option<&str>,
    include_logs: bool,
) -> Reply {
    let message = message.trim();
    if message.is_empty() {
        return Reply::error(ErrorCode::InvalidRequest, BLANK_REPORT);
    }
    let contact_email = contact_email
        .map(str::trim)
        .filter(|email| !email.is_empty());
    let platform_details = hooks.platform_details();
    let logs = include_logs
        .then(|| hooks.recent_logs())
        .flatten()
        .map(|logs| log_attachment(&logs));
    let request = BugReportRequest {
        message,
        contact_email,
        platform,
        app_version: BUILD_LABEL,
        platform_details: Some(&platform_details),
    };
    match api.report_issue(credentials, &request, logs.as_deref()) {
        Ok(()) => Reply::Ack,
        Err(err) => Reply::failed(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{MockApiClient, Scenario};

    struct FakeReport;

    impl ReportHooks for FakeReport {
        fn platform_details(&self) -> String {
            "TestOS 1.0".to_string()
        }

        fn recent_logs(&self) -> Option<Vec<u8>> {
            Some(b"refresh with wst_AbCdEf123456ghijklmnop failed\n".to_vec())
        }
    }

    fn report_issue(message: &str, include_logs: bool) -> Request {
        Request::ReportIssue {
            message: message.to_string(),
            contact_email: Some(" me@example.org ".to_string()),
            include_logs,
        }
    }

    // CORE-036: an app waiting for a link's approval has nothing to log.
    #[test]
    fn a_pending_link_is_not_a_failure() {
        let mut error = ErrorReply {
            code: "link_pending".to_string(),
            message: "Not approved yet.".to_string(),
            details: None,
        };
        assert_eq!(Reply::Error(error.clone()).failure(), None);
        assert_eq!(Reply::Ack.failure(), None);
        error.code = "link_expired".to_string();
        assert_eq!(Reply::Error(error.clone()).failure(), Some(&error));
    }

    /// The saved state for `scenario`, and the mock API its `ReportIssue`
    /// sends through.
    fn saved_state(scenario: &Scenario) -> (SavedState<MockApiClient>, MockApiClient) {
        let api = MockApiClient::new();
        let built = api.clone();
        let saved = SavedState {
            config: scenario.daemon.config.clone(),
            state_path: scenario.state_dir.join("event_state.json"),
            api: Box::new(move |_| Ok(built.clone())),
            report: Arc::new(FakeReport),
        };
        (saved, api)
    }

    // CORE-030: requests and replies the socket carried before CORE-030
    // still decode, so an app and a daemon from either side of an upgrade
    // understand each other.
    #[test]
    fn older_requests_and_replies_still_decode() {
        let requests = [
            r#""Status""#,
            r#""Logout""#,
            r#""FlushBatchNow""#,
            r#""ForceCapture""#,
            r#"{"NoteUserStop":{"source":"cli_daemon_stop"}}"#,
            r#"{"Login":{"email":"a@b.c","password":"pw","device_name":null}}"#,
        ];
        for json in requests {
            serde_json::from_str::<Request>(json).unwrap_or_else(|err| panic!("{json}: {err}"));
        }
        assert!(matches!(
            serde_json::from_str::<Reply>(r#""Ack""#).unwrap(),
            Reply::Ack
        ));
        let status = serde_json::json!({ "Status": { "status": ServiceStatus::default() } });
        assert!(matches!(
            serde_json::from_value::<Reply>(status).unwrap(),
            Reply::Status { .. }
        ));
    }

    // CORE-030: logging a request never shows the sign-in password.
    #[test]
    fn a_logged_request_hides_the_password() {
        let request: Request = serde_json::from_str(
            r#"{"Login":{"email":"a@b.c","password":"hunter2","device_name":null}}"#,
        )
        .unwrap();
        assert!(!format!("{request:?}").contains("hunter2"));
        assert_eq!(request.name(), "Login");
    }

    // CORE-030: nor does logging a link's request or reply show its device code.
    #[test]
    fn a_logged_link_hides_the_device_code() {
        let request: Request =
            serde_json::from_str(r#"{"FinishLink":{"device_code":"dlt_secret"}}"#).unwrap();
        assert!(!format!("{request:?}").contains("dlt_secret"));

        let scenario = Scenario::new();
        let reply = scenario.daemon.handle(Request::StartLink {
            device_name: None,
            server: None,
        });
        assert!(matches!(reply, Reply::LinkStarted { .. }), "{reply:?}");
        assert!(reply.to_json().contains("dlt_mock"));
        assert!(!format!("{reply:?}").contains("dlt_mock"));
    }

    // CORE-030: a request that does not decode gets `unknown_request`.
    #[test]
    fn an_undecodable_request_gets_unknown_request() {
        let reply = handle_json(r#"{"Login":{"password":"hunter2"}}"#, |_| {
            panic!("must not be handled")
        });
        assert!(!reply.contains("hunter2"), "{reply}");
        match serde_json::from_str(&reply).unwrap() {
            Reply::Error(error) => assert!(error.is(ErrorCode::UnknownRequest), "{error:?}"),
            other => panic!("expected an error, got {other:?}"),
        }
    }

    // CORE-030: ReportIssue sends the report attributed to the signed-in
    // device, with the platform's details and its logs redacted.
    #[test]
    fn report_issue_sends_the_platforms_details_and_redacted_logs() {
        let mut scenario = Scenario::authenticated();
        scenario.daemon.report = Arc::new(FakeReport);

        let reply = scenario.daemon.handle(report_issue("  It froze.  ", true));

        assert!(matches!(reply, Reply::Ack), "{reply:?}");
        let state = scenario.api.state();
        let [sent] = state.bug_reports.as_slice() else {
            panic!("expected one report, got {:?}", state.bug_reports);
        };
        assert_eq!(sent.message, "It froze.");
        assert_eq!(sent.contact_email.as_deref(), Some("me@example.org"));
        assert_eq!(sent.platform, "test-platform");
        assert_eq!(sent.platform_details.as_deref(), Some("TestOS 1.0"));
        assert_eq!(sent.bearer.as_deref(), Some("scenario-device-refresh"));
        let logs = String::from_utf8(sent.logs.clone().unwrap()).unwrap();
        assert_eq!(logs, "refresh with [redacted] failed\n");
    }

    // CORE-030: a blank message fails before anything is sent.
    #[test]
    fn report_issue_refuses_a_blank_message() {
        let scenario = Scenario::new();
        match scenario.daemon.handle(report_issue("   ", false)) {
            Reply::Error(error) => {
                assert!(error.is(ErrorCode::InvalidRequest), "{error:?}");
                assert_eq!(
                    error.message,
                    "Describe the issue before sending the report."
                );
            }
            other => panic!("expected an error, got {other:?}"),
        }
        assert!(scenario.api.state().bug_reports.is_empty());
    }

    // CORE-030: with the daemon down, the caller answers Status and
    // ReportIssue from the saved state.
    #[test]
    fn the_saved_state_answers_status_and_report_issue() {
        let scenario = Scenario::authenticated();
        let (saved, api) = saved_state(&scenario);

        match saved.handle(Request::Status) {
            Reply::Status { status } => {
                assert!(status.is_authenticated);
                assert!(!status.is_running);
            }
            other => panic!("expected Status, got {other:?}"),
        }
        assert!(matches!(
            saved.handle(report_issue("It froze.", false)),
            Reply::Ack
        ));
        let state = api.state();
        assert_eq!(
            state.bug_reports[0].bearer.as_deref(),
            Some("scenario-device-refresh")
        );
        assert_eq!(state.bug_reports[0].logs, None);
    }

    // CORE-017, CORE-030: a status read while the daemon is down treats an
    // unparseable state file as signed out but leaves no backup behind, since
    // apps poll status every few seconds and would leave one per poll. Nor
    // does it build an API client, which only ReportIssue needs.
    #[test]
    fn a_saved_status_reads_a_broken_state_file_without_backing_it_up() {
        let scenario = Scenario::new();
        let (mut saved, _) = saved_state(&scenario);
        saved.api = Box::new(|_| panic!("Status must not build an API client"));
        std::fs::write(&saved.state_path, b"{not json").unwrap();

        for _ in 0..3 {
            match saved.handle(Request::Status) {
                Reply::Status { status } => assert!(!status.is_authenticated),
                other => panic!("expected Status, got {other:?}"),
            }
        }

        let backups: Vec<_> = std::fs::read_dir(&scenario.state_dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert!(backups.is_empty(), "status wrote backups: {backups:?}");
    }

    // CORE-030: with the daemon down, any other request fails with
    // `not_running`.
    #[test]
    fn the_saved_state_refuses_requests_that_need_the_daemon() {
        let scenario = Scenario::new();
        let (saved, _) = saved_state(&scenario);
        for request in [
            Request::Logout,
            Request::ForceCapture,
            Request::NoteUserStart,
        ] {
            match saved.handle(request) {
                Reply::Error(error) => assert!(error.is(ErrorCode::NotRunning), "{error:?}"),
                other => panic!("expected not_running, got {other:?}"),
            }
        }
    }

    fn vectors() -> serde_json::Value {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors/requests.json");
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    /// The vectors leave an absent optional field out, where serde writes
    /// `null`.
    fn without_nulls(value: serde_json::Value) -> serde_json::Value {
        match value {
            serde_json::Value::Object(map) => map
                .into_iter()
                .filter(|(_, v)| !v.is_null())
                .map(|(k, v)| (k, without_nulls(v)))
                .collect(),
            serde_json::Value::Array(items) => items.into_iter().map(without_nulls).collect(),
            other => other,
        }
    }

    fn kind(value: &serde_json::Value) -> String {
        match value {
            serde_json::Value::String(name) => name.clone(),
            serde_json::Value::Object(map) => map.keys().next().unwrap().clone(),
            other => panic!("not a request or reply: {other}"),
        }
    }

    // CORE-031: every example request and reply decodes and encodes back to
    // itself, and every kind of request and reply has an example.
    #[test]
    fn the_example_requests_and_replies_match_the_types() {
        let vectors = vectors();
        let mut request_kinds = std::collections::BTreeSet::new();
        for (name, json) in vectors["requests"].as_object().unwrap() {
            let request: Request = serde_json::from_value(json.clone())
                .unwrap_or_else(|err| panic!("request {name}: {err}"));
            let again = without_nulls(serde_json::to_value(&request).unwrap());
            assert_eq!(&again, json, "request {name}");
            assert_eq!(request.name(), kind(json), "request {name}");
            request_kinds.insert(kind(json));
        }
        let mut reply_kinds = std::collections::BTreeSet::new();
        for (name, json) in vectors["replies"].as_object().unwrap() {
            let reply: Reply = serde_json::from_value(json.clone())
                .unwrap_or_else(|err| panic!("reply {name}: {err}"));
            let again = without_nulls(serde_json::to_value(&reply).unwrap());
            assert_eq!(&again, json, "reply {name}");
            reply_kinds.insert(kind(json));
        }

        let every_request = [
            "Login",
            "StartLink",
            "FinishLink",
            "Logout",
            "Status",
            "NoteUserStop",
            "NoteUserStart",
            "QueueUpload",
            "FlushBatchNow",
            "ForceCapture",
            "ReportIssue",
        ];
        assert_eq!(request_kinds, every_request.map(String::from).into());
        let every_reply = [
            "LoggedIn",
            "LinkStarted",
            "Ack",
            "Status",
            "Captured",
            "Error",
        ];
        assert_eq!(reply_kinds, every_reply.map(String::from).into());
        // A new field on the status must get an example too.
        let status = &vectors["replies"]["status"]["Status"]["status"];
        let all_fields = serde_json::to_value(ServiceStatus::default()).unwrap();
        let missing: Vec<_> = all_fields
            .as_object()
            .unwrap()
            .keys()
            .filter(|key| status.get(key.as_str()).is_none())
            .collect();
        assert!(missing.is_empty(), "the status example lacks {missing:?}");
        assert_eq!(status["protocol_version"], PROTOCOL_VERSION);
    }

    // CORE-030: the status says which version of the requests and replies
    // the core speaks.
    #[test]
    fn status_carries_the_protocol_version() {
        let scenario = Scenario::new();
        match scenario.daemon.handle(Request::Status) {
            Reply::Status { status } => assert_eq!(status.protocol_version, PROTOCOL_VERSION),
            other => panic!("expected Status, got {other:?}"),
        }
    }

    // CORE-015, CORE-030: with no loop running, handle_once applies the
    // request in one tick and replies.
    #[test]
    fn handle_once_applies_a_request_without_a_loop() {
        let scenario = Scenario::authenticated();
        assert!(matches!(
            scenario.daemon.handle_once(Request::NoteUserStop {
                source: "ios_pause_button".to_string(),
            }),
            Reply::Ack
        ));
        assert!(matches!(
            scenario.daemon.handle_once(Request::Logout),
            Reply::Ack
        ));
        assert!(!scenario.daemon.status().is_authenticated);
    }
}
