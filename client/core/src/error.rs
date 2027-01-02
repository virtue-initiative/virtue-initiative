use std::io;

use crate::text;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub type CoreResult<T> = Result<T, CoreError>;

/// A failure inside the core. Its `Display` is for logs; what an app shows
/// is [`CoreError::message`], with [`CoreError::code`] for programs and
/// [`CoreError::details`] for developers (CORE-032).
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("serialization error in {context}: {source}")]
    SerdeContext {
        context: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("messagepack encode error: {0}")]
    MessagePackEncode(#[from] rmp_serde::encode::Error),
    #[error("image error: {0}")]
    Image(#[from] image::ImageError),
    #[error("HTTP error: {0}")]
    Http(#[from] ureq::Error),
    #[error("base64 decode error: {0}")]
    Base64(#[from] base64::DecodeError),
    #[error("argon2 error: {0}")]
    Argon2(String),
    /// A failure reply from the API (CORE-026). `code` is the
    /// server's, or `None` when the reply had none, as from a proxy.
    /// `message` is always a sentence for a person: the
    /// server's, or the generic one for the status. `Display` is developer
    /// text for logs and `recent_errors`, so it names the status and code.
    #[error("{}", http_status_display(*status, code.as_deref(), message, details.as_deref()))]
    HttpStatus {
        status: u16,
        code: Option<String>,
        message: String,
        details: Option<String>,
    },
    #[error("service has not been authenticated")]
    NotAuthenticated,
    #[error("service has already been shut down")]
    Shutdown,
    #[error("invalid state: {0}")]
    InvalidState(&'static str),
    #[error("crypto error: {0}")]
    Crypto(&'static str),
    /// A capture came due but there is nothing to capture, such as iOS with
    /// no web page open in Safari. The core skips it quietly (CORE-003).
    #[error("nothing to capture")]
    NothingToCapture,
    /// An app on screen blocks screenshots, so the platform's picture would
    /// be black. The core tells partners instead of uploading it, and alerts them only
    /// when the app is a web `browser` (CORE-038).
    #[error("an app blocked the screenshot")]
    ProtectedScreen { browser: bool },
    #[error("external command failed: {0}")]
    CommandFailed(String),
    #[error("classifier error: {0}")]
    Classifier(String),
    /// A failure the core describes itself, with a message already for a
    /// person (CORE-032), such as a server address it cannot use or a daemon
    /// that did not answer. `details` says what happened underneath.
    #[error("{message}")]
    Coded {
        code: ErrorCode,
        message: String,
        details: Option<String>,
    },
}

/// The codes of the failures the core detects itself (CORE-032). An error
/// from the server carries the server's code instead, so an error reply's
/// code is a string, not one of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    CannotReachServer,
    BadServerReply,
    ServerError,
    NotSignedIn,
    NotRunning,
    TimedOut,
    UnknownRequest,
    UnknownReply,
    InvalidRequest,
    InvalidServerAddress,
    ServerNotFound,
    Failed,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CannotReachServer => "cannot_reach_server",
            Self::BadServerReply => "bad_server_reply",
            Self::ServerError => "server_error",
            Self::NotSignedIn => "not_signed_in",
            Self::NotRunning => "not_running",
            Self::TimedOut => "timed_out",
            Self::UnknownRequest => "unknown_request",
            Self::UnknownReply => "unknown_reply",
            Self::InvalidRequest => "invalid_request",
            Self::InvalidServerAddress => "invalid_server_address",
            Self::ServerNotFound => "server_not_found",
            Self::Failed => "failed",
        }
    }

    /// The local code named `code`, if it is one.
    pub fn parse(code: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(code.to_string())).ok()
    }

    /// The sentence CORE-032 gives this code when nothing more specific is
    /// known.
    pub fn message(self) -> &'static str {
        match self {
            Self::CannotReachServer => text::CORE_CANNOT_REACH_SERVER,
            Self::BadServerReply => text::CORE_BAD_SERVER_REPLY,
            Self::ServerError => text::CORE_SERVER_FAILED,
            Self::NotSignedIn => text::CORE_NOT_SIGNED_IN,
            Self::NotRunning => text::CORE_NOT_RUNNING,
            Self::TimedOut => text::CORE_TIMED_OUT,
            Self::UnknownRequest => text::CORE_UNKNOWN_REQUEST,
            Self::UnknownReply => text::CORE_UNKNOWN_REPLY,
            Self::InvalidRequest => text::CORE_INVALID_REQUEST,
            Self::InvalidServerAddress => text::CORE_INVALID_SERVER_ADDRESS,
            Self::ServerNotFound => text::CORE_SERVER_NOT_FOUND,
            Self::Failed => text::COMMON_SOMETHING_WENT_WRONG,
        }
    }
}

/// `HTTP 403 email_unverified: Please verify... (details)`, for logs.
fn http_status_display(
    status: u16,
    code: Option<&str>,
    message: &str,
    details: Option<&str>,
) -> String {
    let code = code.unwrap_or(ErrorCode::ServerError.as_str());
    match details.filter(|details| !details.trim().is_empty()) {
        Some(details) => format!("HTTP {status} {code}: {message} ({details})"),
        None => format!("HTTP {status} {code}: {message}"),
    }
}

/// CORE-026: the generic sentence for a failure reply with `status`.
pub fn server_message(status: u16) -> &'static str {
    if status >= 500 {
        text::CORE_SERVER_FAILED
    } else {
        text::CORE_SERVER_REFUSED
    }
}

impl CoreError {
    /// A failure the core describes itself, with the code's own sentence
    /// and `details` underneath.
    pub fn coded(code: ErrorCode, details: impl Into<String>) -> Self {
        Self::Coded {
            code,
            message: code.message().to_string(),
            details: Some(details.into()),
        }
    }

    /// A failure the core describes itself, with a more specific sentence.
    pub fn with_message(code: ErrorCode, message: impl Into<String>) -> Self {
        Self::Coded {
            code,
            message: message.into(),
            details: None,
        }
    }

    /// A failure reply with no code, given the generic sentence for its
    /// status (CORE-026).
    pub fn http_status(status: u16, details: impl Into<String>) -> Self {
        Self::HttpStatus {
            status,
            code: None,
            message: server_message(status).to_string(),
            details: Some(details.into()),
        }
    }

    /// For programs (CORE-032): the server's code, or the core's own.
    pub fn code(&self) -> String {
        match self {
            Self::HttpStatus {
                code: Some(code), ..
            } => code.clone(),
            other => other.local_code().as_str().to_string(),
        }
    }

    fn local_code(&self) -> ErrorCode {
        match self {
            Self::HttpStatus { .. } => ErrorCode::ServerError,
            Self::Http(err) if is_unreachable(err) => ErrorCode::CannotReachServer,
            Self::Http(err) if is_unreadable_reply(err) => ErrorCode::BadServerReply,
            Self::NotAuthenticated => ErrorCode::NotSignedIn,
            Self::Coded { code, .. } => *code,
            _ => ErrorCode::Failed,
        }
    }

    /// For a person (CORE-032): always a sentence, safe to show as is.
    pub fn message(&self) -> String {
        match self {
            Self::HttpStatus { message, .. } | Self::Coded { message, .. }
                if !message.trim().is_empty() =>
            {
                message.clone()
            }
            Self::HttpStatus { status, .. } => server_message(*status).to_string(),
            other => other.local_code().message().to_string(),
        }
    }

    /// For developers (CORE-032): what lies under the message, if anything.
    pub fn details(&self) -> Option<String> {
        match self {
            Self::HttpStatus { details, .. } | Self::Coded { details, .. } => details.clone(),
            // Their messages are generic, so the underlying error goes here.
            other => Some(other.to_string()),
        }
    }

    pub fn is_unauthorized(&self) -> bool {
        matches!(self, Self::HttpStatus { status: 401, .. })
    }

    /// CORE-005: whether a reply from the API says this device's session is gone.
    /// Only the code that says so counts: `invalid_session` on a 401, `device_not_found`
    /// on a 404. A 401 or 404 with any other code, or with none, does not.
    pub fn ends_session(&self) -> bool {
        match self {
            Self::HttpStatus {
                status: 401, code, ..
            } => code.as_deref() == Some("invalid_session"),
            Self::HttpStatus {
                status: 404, code, ..
            } => code.as_deref() == Some("device_not_found"),
            _ => false,
        }
    }

    pub fn is_bad_request(&self) -> bool {
        matches!(self, Self::HttpStatus { status: 400, .. })
    }
}

/// A request that never got a reply (CORE-032 `cannot_reach_server`).
pub(crate) fn is_unreachable(err: &ureq::Error) -> bool {
    matches!(
        err,
        ureq::Error::Io(_)
            | ureq::Error::Timeout(_)
            | ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed
            | ureq::Error::Tls(_)
            | ureq::Error::Rustls(_)
            | ureq::Error::ConnectProxyFailed(_)
            | ureq::Error::BodyStalled
            | ureq::Error::TooManyRedirects
            | ureq::Error::RedirectFailed
    )
}

/// A reply that came but could not be read (CORE-032 `bad_server_reply`).
fn is_unreadable_reply(err: &ureq::Error) -> bool {
    matches!(
        err,
        ureq::Error::Json(_)
            | ureq::Error::Protocol(_)
            | ureq::Error::BodyExceedsLimit(_)
            | ureq::Error::LargeResponseHeader(..)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    // CORE-032: every local code has a sentence, and its name round-trips.
    #[test]
    fn every_local_code_has_a_sentence() {
        use ErrorCode::*;
        for code in [
            CannotReachServer,
            BadServerReply,
            ServerError,
            NotSignedIn,
            NotRunning,
            TimedOut,
            UnknownRequest,
            UnknownReply,
            InvalidRequest,
            InvalidServerAddress,
            ServerNotFound,
            Failed,
        ] {
            let message = code.message();
            assert!(message.ends_with('.'), "{code:?}: {message}");
            assert!(!message.contains('\u{2014}'), "{code:?}: {message}");
            assert_eq!(ErrorCode::parse(code.as_str()), Some(code));
            assert_eq!(
                serde_json::to_value(code).unwrap(),
                serde_json::json!(code.as_str())
            );
        }
        assert_eq!(ErrorCode::parse("invented_by_a_server"), None);
    }

    // CORE-032: a server error's log text names its status and code and keeps
    // the details, while its message stays the sentence for a person.
    #[test]
    fn a_server_errors_log_text_names_its_status_and_code() {
        let err = CoreError::HttpStatus {
            status: 403,
            code: Some("email_unverified".into()),
            message: "Please verify your email.".into(),
            details: Some("sent".into()),
        };
        assert_eq!(
            err.to_string(),
            "HTTP 403 email_unverified: Please verify your email. (sent)"
        );
        assert_eq!(err.message(), "Please verify your email.");
        assert_eq!(
            CoreError::http_status(502, "HTTP 502 Bad Gateway").to_string(),
            "HTTP 502 server_error: The server had a problem. Try again later. \
             (HTTP 502 Bad Gateway)"
        );
    }

    // CORE-032: a local failure shows its code's sentence, and the underlying
    // error goes to the details rather than the message.
    #[test]
    fn a_local_failure_keeps_its_cause_out_of_the_message() {
        let cases = [
            (
                CoreError::Io(io::Error::other("/var/lib/virtue: permission denied")),
                "failed",
            ),
            (CoreError::Crypto("HPKE setup failed"), "failed"),
            (CoreError::NotAuthenticated, "not_signed_in"),
            (
                CoreError::Http(ureq::Error::HostNotFound),
                "cannot_reach_server",
            ),
            (
                CoreError::Http(ureq::Error::ConnectionFailed),
                "cannot_reach_server",
            ),
            (
                CoreError::Http(ureq::Error::Json(
                    serde_json::from_str::<u8>("x").unwrap_err(),
                )),
                "bad_server_reply",
            ),
        ];
        for (err, code) in cases {
            assert_eq!(err.code(), code, "{err}");
            let local = ErrorCode::parse(code).unwrap();
            assert_eq!(err.message(), local.message(), "{err}");
            assert_eq!(err.details(), Some(err.to_string()));
        }
    }

    // CORE-032: a server's code and message pass through.
    #[test]
    fn a_server_error_keeps_the_servers_code_and_message() {
        let err = CoreError::HttpStatus {
            status: 401,
            code: Some("invalid_credentials".into()),
            message: "Wrong email or password.".into(),
            details: None,
        };
        assert_eq!(err.code(), "invalid_credentials");
        assert_eq!(err.message(), "Wrong email or password.");
        assert_eq!(err.details(), None);
    }
}

#[cfg(test)]
mod wording_tests {
    use super::ErrorCode::*;

    // CORE-032: the exact sentence for each code.
    #[test]
    fn each_code_has_its_sentence() {
        let cases = [
            (
                CannotReachServer,
                "Can't reach Virtue. Check your internet connection and try again.",
            ),
            (
                BadServerReply,
                "The server sent a reply Virtue could not read. Try again later.",
            ),
            (ServerError, "The server had a problem. Try again later."),
            (
                NotSignedIn,
                "This device is not signed in. Sign in and try again.",
            ),
            (
                NotRunning,
                "Virtue's background service isn't running. Restart Virtue and try again.",
            ),
            (
                TimedOut,
                "Virtue's background service didn't answer. Restart Virtue and try again.",
            ),
            (
                UnknownRequest,
                "Virtue could not understand this request. Restart Virtue to finish updating.",
            ),
            (
                UnknownReply,
                "Virtue's background service is a different version. Restart Virtue to finish updating.",
            ),
            (
                InvalidRequest,
                "That request isn't valid. Check what you entered and try again.",
            ),
            (
                InvalidServerAddress,
                "The server address must start with https://.",
            ),
            (ServerNotFound, "No Virtue server found at that address."),
            (
                Failed,
                "Something went wrong in Virtue. Try again, and report an issue if it keeps happening.",
            ),
        ];
        for (code, sentence) in cases {
            assert_eq!(code.message(), sentence);
        }
    }
}
