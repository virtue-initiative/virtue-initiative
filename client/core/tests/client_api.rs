//! The client API (CORE-007 and its methods), driven through the core's public
//! `Daemon` methods with a loop thread where the method needs one, and through
//! the `Scenario` DSL otherwise.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test client_api
#![cfg(feature = "testing")]

mod common;

use std::time::{Duration, Instant};

use common::*;
use virtue_core::api::SignIn;
use virtue_core::model::Redacted;
use virtue_core::module::status;
use virtue_core::testing::Scenario;
use virtue_core::{ChosenServer, Config, CoreError, DaemonState, Reply, Request};

/// Runs the closure when dropped, including while a failed assertion unwinds.
struct StopOnDrop<F: Fn()>(F);

impl<F: Fn()> Drop for StopOnDrop<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

// ── CORE-007: how the methods behave ─────────────────────────────────────────

// CORE-007: a blocking request has been applied and persisted by the time it returns.
#[test]
fn blocking_requests_are_persisted_before_they_return() {
    let scenario = held_scenario();

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let daemon = &scenario.daemon;
        // A failed assertion must still stop the loop, or the scope never ends.
        let _stop = StopOnDrop(|| daemon.request_stop());

        daemon.note_user_stop("test").expect("note_user_stop");
        assert!(
            persisted(&scenario).lifecycle.monitoring_stopped,
            "note_user_stop"
        );

        daemon.note_user_start().expect("note_user_start");
        assert!(
            !persisted(&scenario).lifecycle.monitoring_stopped,
            "note_user_start"
        );

        daemon.queue_upload(dev("persist me"));
        assert!(
            queued_events_in(&persisted(&scenario))
                .iter()
                .any(|e| e.title.as_deref() == Some("persist me")),
            "queue_upload"
        );

        daemon.force_capture_now();
        assert_eq!(
            persisted(&scenario).screenshot.last_capture_at_ms,
            Some(T0),
            "force_capture_now"
        );

        daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
    });
}

// CORE-007: flush_batch_now blocks until the loop has applied it, then the batch goes out.
#[test]
fn flush_batch_now_returns_once_the_loop_has_applied_it() {
    let scenario = held_scenario();
    assert!(scenario.api.state().batch_uploads.is_empty());

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let _stop = StopOnDrop(|| scenario.daemon.request_stop());

        scenario.daemon.flush_batch_now();
        let uploaded = eventually(|| !scenario.api.state().batch_uploads.is_empty());

        scenario.daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
        assert!(
            uploaded,
            "the held batch should upload without waiting for its interval"
        );
    });
}

// CORE-007: status reads the last-committed state without needing the loop.
#[test]
fn status_reads_the_committed_state_without_the_loop() {
    let scenario = held_scenario();

    // No loop thread exists to answer a request, so this would time out after
    // 30 seconds if status went through one.
    let started = Instant::now();
    let status = scenario.daemon.status();
    assert!(started.elapsed() < Duration::from_secs(2));

    assert!(status.is_authenticated);
    assert_eq!(status.last_loop_at_ms, Some(T0));
    assert_eq!(
        status.pending_batch_count,
        scenario.state().upload.pending_batch_events.len()
    );
}

// CORE-007, CORE-014: request_stop is fire-and-forget and stays queued until a loop consumes it.
#[test]
fn request_stop_does_not_block_and_stops_the_next_loop_that_starts() {
    let scenario = held_scenario();

    let started = Instant::now();
    scenario.daemon.request_stop();
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "request_stop must not wait for a loop"
    );

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let _stop = StopOnDrop(|| scenario.daemon.request_stop());
        let stopped = eventually(|| handle.is_finished());
        if !stopped {
            // Don't hang the test run on a loop that ignored the request.
            scenario.daemon.request_stop();
        }
        handle.join().expect("loop must stop cleanly");
        assert!(
            stopped,
            "the queued stop should end the loop that starts next"
        );
    });
    assert_eq!(
        scenario.state().last_tick_at_ms,
        Some(T0),
        "stopping runs no further tick"
    );
}

// ── CORE-008 / CORE-009: login and logout ────────────────────────────────────

// CORE-008: login revokes the existing session, uses the default name when blank, and enables capture.
#[test]
fn login_revokes_the_existing_session_registers_a_device_and_enables_capture() {
    let scenario = Scenario::authenticated();

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let _stop = StopOnDrop(|| scenario.daemon.request_stop());

        let device_id = scenario
            .daemon
            .login("me@example.org", "secret", Some("   "), None)
            .expect("login succeeds");
        assert_eq!(device_id, "mock-device");

        scenario.daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
    });

    let api = scenario.api.state();
    assert_eq!(
        api.logout_calls,
        vec!["scenario-device-refresh".to_string()],
        "the previous session is revoked"
    );
    assert_eq!(api.register_device_calls.len(), 1);
    assert_eq!(
        api.register_device_calls[0].name, "scenario-device",
        "a blank device name falls back to the platform default"
    );
    drop(api);

    let state = persisted(&scenario);
    assert_eq!(
        state
            .auth
            .device_credentials
            .as_ref()
            .map(|c| c.device_id.as_str()),
        Some("mock-device")
    );
    assert!(state.screenshot.enabled);
}

// CORE-008: a successful login tries to deliver the pending batch with the old session.
#[test]
fn a_successful_login_uploads_the_pending_batch_with_the_old_session() {
    let mut scenario = held_scenario();
    let uploaded_before = scenario.api.state().batch_uploads.len();
    assert!(!scenario.state().upload.pending_batch_events.is_empty());
    scenario
        .login("me@example.org", "secret", None)
        .expect("login succeeds");

    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), uploaded_before + 1);
    assert_eq!(
        api.batch_uploads[uploaded_before].device_refresh_token,
        "scenario-device-refresh"
    );
    assert_eq!(api.logout_calls.len(), 1);
    drop(api);
    assert!(scenario.state().upload.pending_batch_events.is_empty());
}

// CORE-008: every event still queued goes out in the flush before the new session starts.
#[test]
fn a_login_flushes_every_queued_event() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(T0);
    scenario.queue_upload(dev("before the login"));
    scenario
        .login("me@example.org", "secret", None)
        .expect("login succeeds");

    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 1);
    assert_eq!(api.batch_uploads[0].batch.total_count, 1);
    drop(api);
    assert!(queued_events(&scenario).is_empty());
}

// CORE-008: a failed upload of the pending batch does not fail the login.
#[test]
fn a_login_succeeds_when_the_pending_batch_cannot_be_uploaded() {
    let mut scenario = held_scenario();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("api unreachable".into())));
    scenario
        .login("me@example.org", "secret", None)
        .expect("login succeeds");

    assert_eq!(scenario.api.state().logout_calls.len(), 1);
    assert!(scenario.daemon.status().is_authenticated);
    assert!(queued_events(&scenario).is_empty());
}

// CORE-008: a failed flush leaves no backoff behind, so the new session uploads straight away.
#[test]
fn the_new_session_uploads_at_once_after_a_failed_flush() {
    let mut scenario = held_scenario();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("api unreachable".into())));
    scenario.with_state_mut(|s| {
        s.upload.batch_backoff.current_backoff_ms = 20 * 60 * 1_000;
    });
    scenario
        .login("me@example.org", "secret", None)
        .expect("login succeeds");
    let uploaded_before = scenario.api.state().batch_uploads.len();

    scenario.at_t(T0 + 60_000).tick();

    let api = scenario.api.state();
    assert!(api.batch_uploads.len() > uploaded_before);
}

/// Dirties every part of the state a new session must not inherit.
fn dirty_state(scenario: &mut Scenario) {
    scenario.with_state_mut(|s| {
        s.lifecycle.late_wakeups.push_back(600_000);
        s.lifecycle.last_seen_login_ms = Some(T0);
        s.lifecycle.last_seen_logout_ms = Some(T0);
        s.lifecycle.monitoring_stopped = true;
        s.lifecycle.restart_times.push_back(T0);
        s.lifecycle.last_restart_alert_at_ms = Some(T0);
        s.screenshot.last_capture_at_ms = Some(T0);
        s.upload.last_batch_at_ms = Some(T0);
        s.upload.force_flush = true;
        s.upload.bypass_lock = true;
        s.upload.batch_backoff.current_backoff_ms = 60_000;
        s.capture_availability.recent_failures_ms.push(T0);
        s.heartbeat.last_heartbeat_ms = T0;
        s.next_wakeup_at_ms = T0;
        s.last_tick_at_ms = Some(T0);
    });
}

/// Fails unless everything `dirty_state` set was reset.
fn assert_old_state_is_gone(state: &DaemonState) {
    assert!(state.lifecycle.late_wakeups.is_empty());
    assert_eq!(state.lifecycle.last_seen_login_ms, None);
    assert_eq!(state.lifecycle.last_seen_logout_ms, None);
    assert!(!state.lifecycle.monitoring_stopped);
    assert!(state.lifecycle.restart_times.is_empty());
    assert_eq!(state.lifecycle.last_restart_alert_at_ms, None);
    assert_eq!(state.screenshot.last_capture_at_ms, None);
    assert_eq!(state.upload.last_batch_at_ms, None);
    assert!(!state.upload.force_flush);
    assert!(!state.upload.bypass_lock);
    assert_eq!(state.upload.batch_backoff.current_backoff_ms, 0);
    assert!(state.capture_availability.recent_failures_ms.is_empty());
    assert_eq!(state.heartbeat.last_heartbeat_ms, 0);
    assert_eq!(state.next_wakeup_at_ms, 0);
    assert_eq!(state.last_tick_at_ms, None);
    assert!(state.errors.recent.is_empty());
}

// CORE-008: a new session starts from a fresh state, with the old session's errors gone too.
#[test]
fn a_login_starts_from_a_fresh_state() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("server down".into())));
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = None);
    scenario.at_t(T0).tick();
    assert!(!scenario.daemon.status().recent_errors.is_empty());
    dirty_state(&mut scenario);

    scenario
        .login("new@example.org", "secret", None)
        .expect("login succeeds");

    let state = scenario.state();
    assert_old_state_is_gone(&state);
    assert_eq!(state.auth.account_email.as_deref(), Some("new@example.org"));
    assert!(state.screenshot.enabled);
}

// CLIENT-016, CORE-010: the status computed from the state file alone, as a GUI
// reads it with the daemon stopped, names the account until sign-out.
#[test]
fn status_from_the_state_file_names_the_account_until_sign_out() {
    let mut scenario = Scenario::authenticated();
    let email_on_disk = |scenario: &Scenario| {
        let config = Config::new(
            "https://api.example.org",
            "device",
            "platform",
            scenario.state_dir_path().to_path_buf(),
            Duration::from_secs(300),
            Duration::from_secs(60),
        );
        status::build(&persisted(scenario), &config, false).account_email
    };

    scenario
        .login("new@example.org", "secret", None)
        .expect("login succeeds");
    assert_eq!(email_on_disk(&scenario).as_deref(), Some("new@example.org"));

    scenario.logout().expect("logout succeeds");
    assert_eq!(email_on_disk(&scenario), None);
}

// CORE-008: a failed login keeps the existing session.
#[test]
fn a_failed_login_keeps_the_existing_session() {
    let scenario = Scenario::authenticated();
    scenario
        .api
        .program_register_device(Err(CoreError::CommandFailed("wrong password".into())));

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let _stop = StopOnDrop(|| scenario.daemon.request_stop());

        let result = scenario.daemon.login("me@example.org", "wrong", None, None);
        assert!(result.is_err());

        scenario.daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
    });

    assert!(scenario.api.state().logout_calls.is_empty());
    let state = persisted(&scenario);
    assert!(state.auth.device_credentials.is_some());
    assert!(scenario.daemon.status().is_authenticated);
}

// CORE-008, CORE-030, CORE-032: a failed sign-in replies with the server's
// code and sentence, and with the generic one for a reply without a code,
// such as a proxy's 403 or 401 page, so the password is not blamed.
#[test]
fn a_failed_sign_in_replies_with_a_code_and_a_sentence() {
    let cases = [
        (
            CoreError::HttpStatus {
                status: 401,
                code: Some("invalid_credentials".into()),
                message: "Wrong email or password.".into(),
                details: None,
            },
            ("invalid_credentials", "Wrong email or password."),
        ),
        (
            CoreError::http_status(403, "<html>Access denied</html>"),
            (
                "server_error",
                "The server could not complete this request. Try again later.",
            ),
        ),
        (
            CoreError::http_status(401, r#"{"error":"Unauthorized"}"#),
            (
                "server_error",
                "The server could not complete this request. Try again later.",
            ),
        ),
        (
            CoreError::http_status(403, r#"{"error":"Forbidden"}"#),
            (
                "server_error",
                "The server could not complete this request. Try again later.",
            ),
        ),
        (
            CoreError::http_status(502, "<html>Bad gateway</html>"),
            ("server_error", "The server had a problem. Try again later."),
        ),
        (
            CoreError::HttpStatus {
                status: 429,
                code: Some("too_many_requests".into()),
                message: "Too many requests. Wait a moment and try again.".into(),
                details: None,
            },
            (
                "too_many_requests",
                "Too many requests. Wait a moment and try again.",
            ),
        ),
    ];
    for (err, (code, message)) in cases {
        let scenario = Scenario::new();
        scenario.api.program_register_device(Err(err));
        let reply = scenario.daemon.handle_once(Request::Login {
            email: "me@example.org".into(),
            password: Redacted("wrong".into()),
            device_name: None,
            server: None,
            app_transaction_id: None,
        });
        match reply {
            Reply::Error(error) => {
                assert_eq!(
                    (error.code.as_str(), error.message.as_str()),
                    (code, message)
                );
            }
            other => panic!("expected an error, got {other:?}"),
        }
    }
}

// CORE-008: a failed login keeps queued events and keeps queueing new ones.
#[test]
fn a_failed_login_keeps_queueing_events() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_register_device(Err(CoreError::CommandFailed("wrong password".into())));
    scenario.at_t(T0);
    scenario.queue_upload(dev("before the failed login"));
    assert!(scenario.login("me@example.org", "wrong", None).is_err());

    scenario.queue_upload(dev("after the failed login"));
    assert!(scenario.state().upload.device_credentials.is_some());
    assert_eq!(queued_events(&scenario).len(), 2);
}

// CORE-008: a failed login keeps capture running and the account named.
#[test]
fn a_failed_login_keeps_capture_and_the_account() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_register_device(Err(CoreError::CommandFailed("wrong password".into())));
    scenario.at_t(T0);
    let account_email = scenario.state().auth.account_email.clone();
    assert!(scenario.state().screenshot.enabled);
    assert!(scenario.login("me@example.org", "wrong", None).is_err());

    let state = scenario.state();
    assert!(state.screenshot.enabled);
    assert_eq!(state.auth.account_email, account_email);
    assert!(scenario.daemon.status().is_authenticated);
}

// ── CORE-028: choosing a server ──────────────────────────────────────────────

fn chosen_server() -> ChosenServer {
    ChosenServer {
        api_base_url: "https://virtue.example.org/api".into(),
        web_app_url: Some("https://virtue.example.org".into()),
    }
}

// ── CORE-036: signing in with a device link ──────────────────────────────────

fn finish_link(server: Option<&str>) -> Request {
    Request::FinishLink {
        device_code: "dlt_0123".into(),
        device_name: Some("Ada's laptop".into()),
        server: server.map(String::from),
        app_transaction_id: Some("2000000123456789".into()),
    }
}

fn link_pending() -> CoreError {
    CoreError::HttpStatus {
        status: 409,
        code: Some("link_pending".into()),
        message: "This sign-in has not been approved yet.".into(),
        details: None,
    }
}

// CORE-036: a link is asked of the chosen server in the name the device would
// register with, and leaves the state as it was.
#[test]
fn starting_a_link_asks_the_chosen_server_and_changes_nothing() {
    let scenario = Scenario::authenticated();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    let before = serde_json::to_value(scenario.state()).unwrap();

    let reply = scenario.daemon.handle(Request::StartLink {
        device_name: Some("  Ada's laptop ".into()),
        server: Some("virtue.example.org".into()),
    });

    let Reply::LinkStarted { link } = reply else {
        panic!("expected a link, got {reply:?}");
    };
    assert_eq!(link.user_code, "WDJB-MJHT");
    assert!(!link.device_code.is_empty());
    let api = scenario.api.state();
    assert_eq!(
        api.start_device_link_calls,
        [("Ada's laptop".to_string(), "test-platform".to_string())]
    );
    assert_eq!(
        api.api_base_urls.last(),
        Some(&("start_device_link", Some(chosen_server().api_base_url)))
    );
    drop(api);
    assert_eq!(serde_json::to_value(scenario.state()).unwrap(), before);
}

// CORE-036, CORE-008: a blank name and server mean the platform's name and
// the build's default server.
#[test]
fn starting_a_link_with_blanks_uses_the_defaults() {
    let scenario = Scenario::new();
    let reply = scenario.daemon.handle_once(Request::StartLink {
        device_name: Some(" ".into()),
        server: Some("  ".into()),
    });

    assert!(matches!(reply, Reply::LinkStarted { .. }), "{reply:?}");
    let api = scenario.api.state();
    assert!(api.resolve_server_calls.is_empty());
    assert_eq!(api.start_device_link_calls[0].0, "scenario-device");
    assert_eq!(api.api_base_urls, [("start_device_link", None)]);
}

// CORE-036: until the link is approved, finishing it fails with `link_pending`
// and leaves the session, its events and the recent errors alone.
#[test]
fn finishing_a_pending_link_changes_nothing() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(T0);
    scenario.queue_upload(dev("before the sign-in"));
    for _ in 0..3 {
        scenario.api.program_register_device(Err(link_pending()));
        match scenario.daemon.handle_once(finish_link(None)) {
            Reply::Error(error) => assert_eq!(error.code, "link_pending"),
            other => panic!("expected link_pending, got {other:?}"),
        }
    }

    assert!(scenario.api.state().logout_calls.is_empty());
    let status = scenario.status();
    assert_eq!(
        status.account_email.as_deref(),
        Some("scenario@example.org")
    );
    assert!(
        status.recent_errors.is_empty(),
        "{:?}",
        status.recent_errors
    );
}

// CORE-036, CORE-008: an approved link signs in as `login` does: with the
// name, the server and the App Store transaction, ending the old session, and
// with the account's email from the server.
#[test]
fn finishing_an_approved_link_signs_in() {
    let mut scenario = Scenario::authenticated();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .api
        .state()
        .default_device_settings
        .owner_email_verified = Some(false);

    let reply = scenario
        .daemon
        .handle_once(finish_link(Some("virtue.example.org")));

    match reply {
        Reply::LoggedIn { device_id } => assert_eq!(device_id, "mock-device"),
        other => panic!("expected LoggedIn, got {other:?}"),
    }
    let api = scenario.api.state();
    let [call] = api.register_device_calls.as_slice() else {
        panic!("expected one call, got {:?}", api.register_device_calls);
    };
    assert!(
        matches!(&call.sign_in, SignIn::Link { device_code } if device_code.0 == "dlt_0123"),
        "{:?}",
        call.sign_in
    );
    assert_eq!(call.name, "Ada's laptop");
    assert_eq!(call.app_transaction_id.as_deref(), Some("2000000123456789"));
    assert_eq!(api.logout_calls, ["scenario-device-refresh"]);
    drop(api);

    let status = scenario.status();
    assert_eq!(status.account_email.as_deref(), Some("linked@example.org"));
    assert_eq!(status.email_unconfirmed, Some(true));
    assert_eq!(status.api_base_url, chosen_server().api_base_url);
    assert_eq!(
        status.remembered_server.as_deref(),
        Some("virtue.example.org")
    );
    assert!(scenario.state().screenshot.enabled);
}

// CORE-036, CORE-035: signing back in with a link restores the remembered device.
#[test]
fn a_link_restores_the_remembered_device() {
    let mut scenario = Scenario::new();
    for _ in 0..2 {
        let reply = scenario.daemon.handle_once(finish_link(None));
        assert!(matches!(reply, Reply::LoggedIn { .. }), "{reply:?}");
        scenario.logout().expect("logout succeeds");
    }
    let api = scenario.api.state();
    assert_eq!(api.register_device_calls[0].device_id, None);
    assert_eq!(
        api.register_device_calls[1].device_id.as_deref(),
        Some("mock-device")
    );
}

// CORE-028, CORE-010: a session on a chosen server sends everything there and its status names it.
#[test]
fn a_session_on_a_chosen_server_sends_everything_there() {
    let mut scenario = Scenario::new();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .expect("login succeeds");

    let status = scenario.status();
    assert_eq!(status.api_base_url, "https://virtue.example.org/api");
    assert_eq!(
        status.web_app_url.as_deref(),
        Some("https://virtue.example.org")
    );

    scenario.queue_upload(dev("on my server"));
    scenario.at_t(T0).flush_batch_now().tick();

    let api = scenario.api.state();
    assert_eq!(api.resolve_server_calls, vec!["virtue.example.org"]);
    assert!(
        api.api_base_urls
            .iter()
            .any(|(call, _)| *call == "upload_batch"),
        "a batch went out: {:?}",
        api.api_base_urls
    );
    for (call, url) in &api.api_base_urls {
        assert_eq!(
            url.as_deref(),
            Some("https://virtue.example.org/api"),
            "{call} went to the chosen server"
        );
    }
}

// CORE-028: the chosen server outlasts a daemon restart.
#[test]
fn a_chosen_server_survives_a_restart() {
    let mut scenario = Scenario::new();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .expect("login succeeds");

    let mut next = restart_with(&scenario, T0, |_, _| {});
    assert_eq!(next.status().api_base_url, "https://virtue.example.org/api");
    next.at_t(T0).tick();
    let api = next.api.state();
    assert!(
        !api.api_base_urls.is_empty(),
        "the restarted daemon talked to the API"
    );
    assert!(
        api.api_base_urls
            .iter()
            .all(|(_, url)| url.as_deref() == Some("https://virtue.example.org/api")),
        "{:?}",
        api.api_base_urls
    );
}

// CORE-009, CORE-028: logout revokes on the chosen server, then the device is back on the default.
#[test]
fn logout_returns_the_device_to_the_default_server() {
    let mut scenario = Scenario::new();
    let default_url = scenario.status().api_base_url;
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .expect("login succeeds");

    scenario.logout().expect("logout succeeds");

    assert_eq!(
        scenario.api.state().api_base_urls.last(),
        Some(&("logout", Some("https://virtue.example.org/api".to_string())))
    );
    let status = scenario.status();
    assert_eq!(status.api_base_url, default_url);
    assert_eq!(status.web_app_url, None);
}

// CORE-008, CORE-028: a login to a server that does not resolve keeps the current session.
#[test]
fn a_login_to_a_server_that_does_not_resolve_keeps_the_current_session() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_resolve_server(Err(CoreError::with_message(
            virtue_core::ErrorCode::ServerNotFound,
            "No Virtue server found at https://nowhere.example.org.",
        )));

    let err = scenario
        .login_to_server("me@example.org", "secret", "nowhere.example.org")
        .unwrap_err();

    assert_eq!(
        err.to_string(),
        "No Virtue server found at https://nowhere.example.org."
    );
    let api = scenario.api.state();
    assert!(api.register_device_calls.is_empty());
    assert!(api.logout_calls.is_empty());
    drop(api);
    assert!(scenario.status().is_authenticated);
    assert_eq!(scenario.status().web_app_url, None);
}

// CORE-008, CORE-009, CORE-010: the server is remembered as typed, less the
// surrounding whitespace, through logout and a restart, until a login to the
// default server.
#[test]
fn the_typed_server_is_remembered_until_a_login_to_the_default_one() {
    let mut scenario = Scenario::new();
    assert_eq!(scenario.status().remembered_server, None);
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "  virtue.example.org/ \n")
        .expect("login succeeds");
    let typed = Some("virtue.example.org/");
    assert_eq!(scenario.status().remembered_server.as_deref(), typed);

    scenario.logout().expect("logout succeeds");
    assert_eq!(scenario.status().remembered_server.as_deref(), typed);
    let mut next = restart_with(&scenario, T0, |_, _| {});
    assert_eq!(next.status().remembered_server.as_deref(), typed);

    next.login("me@example.org", "secret", None)
        .expect("login succeeds");
    assert_eq!(next.status().remembered_server, None);
    next.logout().expect("logout succeeds");
    assert_eq!(next.status().remembered_server, None);
}

// CORE-008: a blank server is the build's default one, so it is neither
// resolved nor remembered.
#[test]
fn a_blank_server_signs_in_to_the_default_one() {
    let mut scenario = Scenario::new();
    let reply = scenario.daemon.handle_once(Request::Login {
        email: "me@example.org".to_string(),
        password: Redacted("secret".to_string()),
        device_name: None,
        server: Some("  ".to_string()),
        app_transaction_id: None,
    });

    assert!(matches!(reply, Reply::LoggedIn { .. }), "{reply:?}");
    assert!(scenario.api.state().resolve_server_calls.is_empty());
    let status = scenario.status();
    assert_eq!(status.remembered_server, None);
    assert_eq!(status.web_app_url, None);
}

// CORE-008: a failed login leaves the remembered server unchanged.
#[test]
fn a_failed_login_keeps_the_remembered_server() {
    let mut scenario = Scenario::new();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .expect("login succeeds");
    scenario.logout().expect("logout succeeds");

    scenario
        .api
        .program_resolve_server(Err(CoreError::with_message(
            virtue_core::ErrorCode::ServerNotFound,
            "No Virtue server found at https://nowhere.example.org.",
        )));
    assert!(
        scenario
            .login_to_server("me@example.org", "secret", "nowhere.example.org")
            .is_err()
    );
    scenario
        .api
        .program_register_device(Err(CoreError::CommandFailed("wrong password".into())));
    assert!(scenario.login("me@example.org", "wrong", None).is_err());

    assert_eq!(
        scenario.status().remembered_server.as_deref(),
        Some("virtue.example.org")
    );
}

// CORE-009: the logout of a device the server rejects keeps the remembered server too.
#[test]
fn a_rejected_device_keeps_the_remembered_server() {
    let mut scenario = Scenario::new();
    scenario.api.program_resolve_server(Ok(chosen_server()));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .expect("login succeeds");
    scenario.api.program_batch(Err(CoreError::HttpStatus {
        status: 401,
        code: Some("invalid_session".to_string()),
        message: "Gone.".to_string(),
        details: None,
    }));
    scenario.queue_upload(dev("rejected"));
    scenario.at_t(T0).flush_batch_now().tick();

    let status = scenario.status();
    assert!(!status.is_authenticated);
    assert_eq!(
        status.remembered_server.as_deref(),
        Some("virtue.example.org")
    );
}

// CORE-009: logout revokes the session best-effort, clears the credentials and disables capture.
#[test]
fn logout_clears_credentials_and_capture_even_when_the_revoke_fails() {
    let mut scenario = held_scenario();
    scenario
        .api
        .state()
        .logout_responses
        .push_back(Err(CoreError::CommandFailed("api unreachable".into())));
    assert!(!scenario.state().upload.pending_batch_events.is_empty());

    scenario
        .logout()
        .expect("logout succeeds despite the API error");

    let state = scenario.state();
    assert_eq!(
        scenario.api.state().logout_calls.len(),
        1,
        "revoke attempted"
    );
    assert!(state.auth.device_credentials.is_none());
    assert!(state.upload.device_credentials.is_none());
    assert!(!state.screenshot.enabled);
    assert!(state.upload.pending_batch_events.is_empty());

    // Nothing is captured or queued once logged out.
    scenario.queue_upload(dev("after logout"));
    let calls_before = scenario.platform.take_call_count();
    scenario.at_t(T0 + 600_000).tick();
    assert_eq!(scenario.platform.take_call_count(), calls_before);
    assert!(queued_events(&scenario).is_empty());
}

// CORE-009: logout resets the whole state, including the recent errors.
#[test]
fn logout_resets_the_whole_state() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("server down".into())));
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = None);
    scenario.at_t(T0).tick();
    assert!(!scenario.daemon.status().recent_errors.is_empty());
    dirty_state(&mut scenario);

    scenario.logout().expect("logout succeeds");

    let state = scenario.state();
    assert_old_state_is_gone(&state);
    assert_eq!(state.auth.account_email, None);
}

// CORE-009, CORE-005: a device the server no longer knows is logged out locally, and the reason
// stays visible.
#[test]
fn a_device_the_server_rejects_is_logged_out() {
    for (status, code) in [(401, "invalid_session"), (404, "device_not_found")] {
        let mut scenario = Scenario::authenticated();
        scenario.api.program_batch(Err(CoreError::HttpStatus {
            status,
            code: Some(code.to_string()),
            message: "Gone.".to_string(),
            details: None,
        }));
        scenario.at_t(T0).tick();

        let state = scenario.state();
        assert!(
            state.auth.device_credentials.is_none(),
            "HTTP {status} on the batch upload should log the device out"
        );
        assert!(!state.screenshot.enabled);
        let service_status = scenario.status();
        assert!(!service_status.is_authenticated);
        assert!(
            service_status
                .recent_errors
                .iter()
                .any(|e| e.message.contains("logging out"))
        );
    }
}

// CORE-005: a 401 or 404 logs the device out only for its own code.
#[test]
fn only_the_session_codes_log_a_device_out() {
    let coded = |status: u16, code: &str| CoreError::HttpStatus {
        status,
        code: Some(code.to_string()),
        message: "Sentence.".to_string(),
        details: None,
    };
    for (err, logged_out) in [
        (coded(401, "invalid_session"), true),
        (coded(404, "device_not_found"), true),
        (coded(401, "some_other_code"), false),
        (coded(404, "not_found"), false),
        (coded(401, "invalid_credentials"), false),
        (CoreError::http_status(401, "no code"), false),
        (CoreError::http_status(404, "no code"), false),
    ] {
        let mut scenario = Scenario::authenticated();
        scenario.api.program_batch(Err(err));
        scenario.at_t(T0).tick();
        assert_eq!(
            scenario.state().auth.device_credentials.is_none(),
            logged_out,
            "logged out: {logged_out}"
        );
    }
}

// ── CORE-011 / CORE-022: user stop and start ─────────────────────────────────

// CORE-011: note_user_stop records the stop and alerts at once, without waiting for the batch interval.
#[test]
fn note_user_stop_records_the_stop_and_sends_an_immediate_alert() {
    let mut scenario = Scenario::authenticated();
    hold_batches(&mut scenario);

    scenario.at_t(T0).note_user_stop("tray").tick();

    assert!(scenario.state().lifecycle.monitoring_stopped);
    assert!(persisted(&scenario).lifecycle.monitoring_stopped);
    let api = scenario.api.state();
    assert_eq!(
        api.batch_uploads.len(),
        1,
        "the alert is not held for the interval"
    );
    assert_eq!(api.notify_calls.len(), 1);
    assert_eq!(api.notify_calls[0].payload.event_type, "user_stop");
    assert!(api.notify_calls[0].payload.risk >= 0.9);
}

// CORE-022: note_user_start resumes tamper detection and sends user_start.
#[test]
fn note_user_start_after_a_stop_sends_user_start_and_resumes_detection() {
    let mut scenario = held_scenario();
    scenario.at_t(T0 + 1_000).note_user_stop("test").tick();
    hold_batches(&mut scenario);

    scenario.note_user_start();

    assert!(!scenario.state().lifecycle.monitoring_stopped);
    assert_eq!(queued_count(&scenario, "user_start"), 1);

    // The time spent stopped is not measured against the old schedule.
    scenario.at_t(T0 + 3_600_000).tick();
    assert_eq!(missed_alerts(&scenario), 0);

    // Detection is back on: a late wakeup now counts.
    tick_with_lateness(&mut scenario, &[600_000]);
    assert_eq!(missed_alerts(&scenario), 1);
}

// CORE-022: with no stop active note_user_start does nothing.
#[test]
fn note_user_start_without_a_stop_sends_nothing_and_keeps_the_schedule() {
    let mut scenario = held_scenario();
    let before = queued_events(&scenario);
    let scheduled = wakeup(&scenario);

    scenario.note_user_start();

    assert_eq!(queued_events(&scenario), before);
    assert_eq!(wakeup(&scenario), scheduled);
    // The schedule is intact, so a late wakeup is still caught.
    tick_with_lateness(&mut scenario, &[600_000]);
    assert_eq!(missed_alerts(&scenario), 1);
}

// CORE-033, CORE-022: a restart leaves a user stop in place and sends no user_start.
#[test]
fn restarting_after_a_user_stop_stays_stopped() {
    let mut first = held_scenario();
    first.at_t(T0 + 1_000).note_user_stop("test").tick();

    let mut second =
        Scenario::authenticated_with_state_dir_at(first.state_dir_path().to_path_buf(), T0 + 5_000);
    hold_batches(&mut second);
    second.tick();

    assert!(second.state().lifecycle.monitoring_stopped);
    assert!(second.status().monitoring_stopped);
    assert_eq!(second.status().monitoring_stopped_at_ms, Some(T0 + 1_000));
    assert_eq!(queued_count(&second, "user_start"), 0);
}

// CORE-011, CORE-022: a stop or start whose caller timed out is never applied
// later, so monitoring stays as the failed call left it.
#[test]
fn a_stop_or_start_that_timed_out_is_not_applied_later() {
    let mut scenario = held_scenario();
    scenario
        .daemon
        .set_request_timeout_for_test(Duration::from_millis(50));

    // No loop runs, so the stop times out while still queued.
    assert!(scenario.daemon.note_user_stop("test").is_err());
    scenario.daemon.tick_once();
    assert!(
        !scenario.status().monitoring_stopped,
        "the stop was skipped"
    );
    assert!(!persisted(&scenario).lifecycle.monitoring_stopped);
    assert_eq!(queued_count(&scenario, "user_stop"), 0);

    let mut scenario = held_scenario();
    scenario.at_t(T0 + 1_000).note_user_stop("test").tick();
    hold_batches(&mut scenario);
    scenario.tick();
    scenario
        .daemon
        .set_request_timeout_for_test(Duration::from_millis(50));
    assert!(scenario.daemon.note_user_start().is_err());
    scenario.daemon.tick_once();
    assert!(
        scenario.status().monitoring_stopped,
        "the start was skipped"
    );
    assert_eq!(queued_count(&scenario, "user_start"), 0);
}

// CORE-011, CORE-022: a stop or start that could not be saved fails and does
// not take effect.
#[cfg(unix)]
#[test]
fn a_stop_or_start_that_cannot_be_saved_fails_and_changes_nothing() {
    use std::os::unix::fs::PermissionsExt;

    let scenario = held_scenario();
    let dir = scenario.state_dir_path().to_path_buf();
    let set_mode =
        |mode| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
    set_mode(0o555);
    let _restore = StopOnDrop(|| set_mode(0o755));
    if std::fs::write(dir.join("probe"), b"").is_ok() {
        eprintln!("skipped: a read-only folder is still writable here (running as root?)");
        return;
    }

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let daemon = &scenario.daemon;
        let _stop = StopOnDrop(|| daemon.request_stop());

        let err = daemon
            .note_user_stop("test")
            .expect_err("the stop was not saved");
        assert_eq!(err.code(), "failed");
        let details = err.details().unwrap_or_default();
        assert!(details.contains("could not be saved"), "{details}");
        assert!(
            !daemon.status().monitoring_stopped,
            "the stop is not in effect"
        );

        daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
    });
    set_mode(0o755);
    assert!(!persisted(&scenario).lifecycle.monitoring_stopped);

    // The same for a start: stop for real, then fail to resume.
    let mut scenario = held_scenario();
    scenario.at_t(T0 + 1_000).note_user_stop("test").tick();
    let dir = scenario.state_dir_path().to_path_buf();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        let daemon = &scenario.daemon;
        let _stop = StopOnDrop(|| daemon.request_stop());

        assert!(daemon.note_user_start().is_err());
        assert!(daemon.status().monitoring_stopped, "still stopped");

        daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
    });
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(persisted(&scenario).lifecycle.monitoring_stopped);
}

// CORE-022: queue_note_user_start does not wait for a loop and is applied before anything queued after it.
#[test]
fn queue_note_user_start_is_applied_before_requests_queued_after_it() {
    let mut scenario = held_scenario();
    scenario.at_t(T0 + 1_000).note_user_stop("test").tick();
    hold_batches(&mut scenario);
    scenario.tick(); // persists the held batch for the loop-less requests below
    assert!(scenario.state().lifecycle.monitoring_stopped);

    let started = Instant::now();
    scenario.daemon.queue_note_user_start("test");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the queued form must not wait for a loop"
    );
    assert!(
        scenario.state().lifecycle.monitoring_stopped,
        "not applied yet"
    );

    // A caller such as `login` queues behind it and blocks until a loop runs.
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.queue_upload(dev("after the resume")));
        while !handle.is_finished() {
            scenario.daemon.tick_once();
            std::thread::sleep(Duration::from_millis(5));
        }
        handle.join().expect("queue_upload returns");
    });

    assert!(!scenario.state().lifecycle.monitoring_stopped);
    let kinds: Vec<String> = queued_events(&scenario)
        .into_iter()
        .map(|e| e.title.unwrap_or(e.kind))
        .collect();
    let resumed = kinds.iter().position(|k| k == "user_start");
    let after = kinds.iter().position(|k| k == "after the resume");
    assert!(
        resumed.is_some() && after.is_some() && resumed < after,
        "user_start must be queued ahead of the later request: {kinds:?}"
    );
}
