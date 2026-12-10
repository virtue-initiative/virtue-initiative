//! Signing in on Windows (CLIENT-004).
//!
//! Every other request goes to the core as it is. A sign-in goes through
//! `Daemon::login` instead of `Daemon::handle`, because the sentences
//! CLIENT-004 requires depend on which `CoreError` it failed with, and a
//! CORE-030 error reply does not carry that yet (#959 is to move this
//! mapping into the core for every platform).

use virtue_core::api::ApiTransport;
use virtue_core::{CoreError, Daemon, ErrorCode, PlatformHooks, Reply};

/// Signs in, replying as `Daemon::handle` would, but with the CLIENT-004
/// wording for a failure.
pub fn login<P: PlatformHooks, A: ApiTransport + Send + Sync + 'static>(
    daemon: &Daemon<P, A>,
    email: &str,
    password: &str,
    device_name: Option<&str>,
    server: Option<&str>,
) -> Reply {
    match daemon.login(email, password, device_name, server) {
        Ok(device_id) => Reply::LoggedIn { device_id },
        Err(err) => Reply::error(ErrorCode::Failed, login_error_message(&err)),
    }
}

const BAD_CREDENTIALS: &str = "Sign in failed. Check your email and password and try again.";
const UNREACHABLE: &str = "Can't reach Virtue. Check your internet connection and try again.";

/// CLIENT-004: the plain sign-in failure text shown instead of raw core text.
fn login_error_message(err: &CoreError) -> String {
    match err {
        CoreError::HttpStatus {
            status: 400 | 401 | 403,
            ..
        } => BAD_CREDENTIALS.to_string(),
        CoreError::Http(_) | CoreError::Io(_) => UNREACHABLE.to_string(),
        other => with_period(&format!("Sign in failed. {other}")),
    }
}

fn with_period(text: &str) -> String {
    if text.ends_with(['.', '!', '?']) {
        text.to_string()
    } else {
        format!("{text}.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;

    fn msg(err: CoreError) -> String {
        login_error_message(&err)
    }

    // CLIENT-004: a rejected email or password reads as a plain sign-in failure.
    #[test]
    fn rejected_credentials_show_the_plain_sign_in_failure() {
        let err = CoreError::HttpStatus {
            status: 401,
            message: "Invalid email or password".to_string(),
        };
        assert_eq!(msg(err), BAD_CREDENTIALS);
    }

    // CLIENT-004: a request that never reaches the server tells the user to check their connection.
    #[test]
    fn unreachable_server_shows_the_connection_message() {
        let err = CoreError::Io(io::Error::other("No such host is known."));
        assert_eq!(msg(err), UNREACHABLE);
    }

    // CLIENT-004: any other failure keeps its detail, with a terminal period.
    #[test]
    fn other_failures_get_a_prefix_and_a_period() {
        let err = CoreError::HttpStatus {
            status: 500,
            message: "Server error".to_string(),
        };
        assert_eq!(msg(err), "Sign in failed. Server error.");
    }
}
