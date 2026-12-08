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

use crate::api::{ApiTransport, BugReportRequest};
use crate::build_info::BUILD_LABEL;
use crate::config::Config;
use crate::daemon::{Daemon, DaemonRequest, DaemonState};
use crate::error::{CoreError, CoreResult};
use crate::force_capture;
use crate::logging::log_attachment;
use crate::model::{DeviceCredentials, Redacted, ServiceStatus};
use crate::module::status;
use crate::module::upload::Upload;
use crate::platform::{PlatformHooks, ReportHooks};
use crate::state::load_state;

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
    Ack,
    /// Boxed: by far the largest payload, and an unboxed one would size
    /// every reply.
    Status {
        status: Box<ServiceStatus>,
    },
    Captured {
        /// `uploaded`, `not_captured` or `pending`
        /// ([`force_capture::ForcedCaptureOutcome::code`]).
        outcome: String,
        /// The CLIENT-008 wording for `outcome`.
        message: String,
    },
    Error(ErrorReply),
}

/// A failed request (CORE-030).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorReply {
    pub code: ErrorCode,
    /// For a person. Today it is the core's error text; #959 is to make it a
    /// full sentence for every code.
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// The core could not decode the request, e.g. one from a newer app.
    UnknownRequest,
    /// The request was decoded but asks for something invalid.
    InvalidRequest,
    /// No daemon is running to answer it.
    NotRunning,
    /// Anything else. The message says what.
    Failed,
    /// A code from a newer core that this one does not know.
    #[serde(other)]
    Other,
}

impl Reply {
    pub fn error(code: ErrorCode, message: impl Into<String>) -> Self {
        Self::Error(ErrorReply {
            code,
            message: message.into(),
        })
    }

    fn failed(err: &CoreError) -> Self {
        Self::error(ErrorCode::Failed, err.to_string())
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
                "Virtue could not understand this request. Restart Virtue to finish updating.",
            )
        }
    };
    reply.to_json()
}

impl<P: PlatformHooks, A: ApiTransport + Send + Sync + 'static> Daemon<P, A> {
    /// Answers one request (CORE-030). Blocks until the loop has applied it,
    /// except `Status` and `ReportIssue`, which need nothing from the loop.
    pub fn handle(&self, request: Request) -> Reply {
        tracing::debug!(request = request.name(), "handling request");
        match request {
            Request::Login {
                email,
                password,
                device_name,
                server,
            } => match self.login(&email, &password, device_name.as_deref(), server.as_deref()) {
                Ok(device_id) => Reply::LoggedIn { device_id },
                Err(err) => Reply::failed(&err),
            },
            Request::Logout => Reply::from_result(self.logout()),
            Request::Status => Reply::Status {
                status: Box::new(self.status()),
            },
            Request::NoteUserStop { source } => {
                Reply::from_result(self.call(|reply| DaemonRequest::NoteUserStop { source, reply }))
            }
            Request::NoteUserStart => {
                Reply::from_result(self.call(|reply| DaemonRequest::NoteUserStart { reply }))
            }
            Request::QueueUpload { upload } => {
                Reply::from_result(self.call(|reply| DaemonRequest::QueueUpload { upload, reply }))
            }
            Request::FlushBatchNow => {
                Reply::from_result(self.call(|reply| DaemonRequest::FlushBatchNow { reply }))
            }
            Request::ForceCapture => self.force_capture_and_wait(),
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

    /// CORE-021, then waits for the batch holding the screenshot as CLIENT-008
    /// describes, so the reply says what actually happened.
    fn force_capture_and_wait(&self) -> Reply {
        let before = self.status();
        if let Err(err) = self.call(|reply| DaemonRequest::ForceCapture { reply }) {
            return Reply::failed(&err);
        }
        match force_capture::wait_for_upload(
            &before,
            force_capture::DEFAULT_UPLOAD_TIMEOUT,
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

/// What a caller whose daemon is not running answers from (CORE-030):
/// `Status` and `ReportIssue` from the saved state, and `not_running` for the
/// rest.
pub struct SavedState<A: ApiTransport> {
    /// The same configuration the daemon is built with.
    pub config: Config,
    pub state_path: PathBuf,
    pub api: A,
    pub report: Arc<dyn ReportHooks>,
}

impl<A: ApiTransport> SavedState<A> {
    pub fn handle(&self, request: Request) -> Reply {
        match request {
            Request::Status => match load_state::<DaemonState>(&self.state_path) {
                Ok(state) => Reply::Status {
                    status: Box::new(status::build(&state, &self.config, false)),
                },
                Err(err) => Reply::failed(&err),
            },
            Request::ReportIssue {
                message,
                contact_email,
                include_logs,
            } => {
                // Attributed to the device when its credentials can be read,
                // and sent anonymously otherwise (CLIENT-016).
                let credentials = load_state::<DaemonState>(&self.state_path)
                    .ok()
                    .and_then(|state| state.auth.device_credentials);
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
            _ => not_running(),
        }
    }
}

/// The reply to a request that needs a daemon when none is running. The
/// wording is CLIENT-004's for Linux and macOS.
pub fn not_running() -> Reply {
    Reply::error(
        ErrorCode::NotRunning,
        "failed to connect to daemon (is it running?)",
    )
}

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
        return Reply::error(ErrorCode::InvalidRequest, "message is required");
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
        Err(err) => Reply::error(
            ErrorCode::Failed,
            format!("failed to submit bug report: {err}"),
        ),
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

    fn saved_state(scenario: &Scenario) -> SavedState<MockApiClient> {
        SavedState {
            config: scenario.daemon.config.clone(),
            state_path: scenario.state_dir.join("event_state.json"),
            api: MockApiClient::new(),
            report: Arc::new(FakeReport),
        }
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

    // CORE-030: a request that does not decode gets `unknown_request`.
    #[test]
    fn an_undecodable_request_gets_unknown_request() {
        let reply = handle_json(r#"{"Login":{"password":"hunter2"}}"#, |_| {
            panic!("must not be handled")
        });
        assert!(!reply.contains("hunter2"), "{reply}");
        match serde_json::from_str(&reply).unwrap() {
            Reply::Error(error) => assert_eq!(error.code, ErrorCode::UnknownRequest),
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
                assert_eq!(error.code, ErrorCode::InvalidRequest);
                assert_eq!(error.message, "message is required");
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
        let saved = saved_state(&scenario);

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
        let state = saved.api.state();
        assert_eq!(
            state.bug_reports[0].bearer.as_deref(),
            Some("scenario-device-refresh")
        );
        assert_eq!(state.bug_reports[0].logs, None);
    }

    // CORE-030: with the daemon down, any other request fails with
    // `not_running`.
    #[test]
    fn the_saved_state_refuses_requests_that_need_the_daemon() {
        let scenario = Scenario::new();
        let saved = saved_state(&scenario);
        for request in [
            Request::Logout,
            Request::ForceCapture,
            Request::NoteUserStart,
        ] {
            match saved.handle(request) {
                Reply::Error(error) => assert_eq!(error.code, ErrorCode::NotRunning),
                other => panic!("expected not_running, got {other:?}"),
            }
        }
    }
}
