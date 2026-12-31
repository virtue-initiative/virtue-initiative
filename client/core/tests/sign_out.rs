//! Signing out while the server can't be reached, and what is sent later
//! (CORE-009, CORE-039). Driven through the `Scenario` DSL.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test sign_out
#![cfg(feature = "testing")]

mod common;

use std::time::Duration;

use common::{T0, dev, dev_with_risk, held_scenario, persisted, queued_events};
use virtue_core::model::ChosenServer;
use virtue_core::module::status;
use virtue_core::testing::Scenario;
use virtue_core::{Config, CoreError, StatusHeadline};

/// Longer than the longest wait between two tries.
const RETRY_MS: i64 = 21 * 60 * 1_000;
/// The token of the session `Scenario::authenticated` starts with.
const OLD_TOKEN: &str = "scenario-device-refresh";
const OLD_DEVICE: &str = "scenario-device";

/// What reached the server since `from` calls ago, as `(call, server)`.
fn calls_since(scenario: &Scenario, from: usize) -> Vec<&'static str> {
    scenario.api.state().api_base_urls[from..]
        .iter()
        .map(|(call, _)| *call)
        .collect()
}

/// The tokens of the uploads that held at least one event, with their counts.
fn uploads(scenario: &Scenario) -> Vec<(String, u32)> {
    scenario
        .api
        .state()
        .batch_uploads
        .iter()
        .map(|call| (call.device_refresh_token.clone(), call.batch.total_count))
        .collect()
}

fn logouts(scenario: &Scenario) -> Vec<String> {
    scenario.api.state().logout_calls.clone()
}

/// A device with one 90% event queued that signed out while offline, after a
/// first try to tell the server failed. Nothing has reached the server.
fn signed_out_offline() -> Scenario {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(T0).api.set_offline(true);
    scenario.queue_upload(dev_with_risk("before the sign-out", 0.9));
    scenario.logout().expect("signing out works offline");
    scenario.tick();
    assert!(scenario.api.state().unreachable_calls > 0, "it tried");
    assert!(uploads(&scenario).is_empty());
    assert!(logouts(&scenario).is_empty());
    scenario
}

/// Ticks a few times, far enough apart that every retry is due.
fn run_a_while(scenario: &mut Scenario) {
    for _ in 0..4 {
        scenario.advance(RETRY_MS).tick();
    }
}

fn invalid_session() -> CoreError {
    CoreError::HttpStatus {
        status: 401,
        code: Some("invalid_session".into()),
        message: "Sign in again.".into(),
        details: None,
    }
}

// CORE-009, CORE-039: signing out offline sends the queue, its alert email and
// the logout once each when the server is back.
#[test]
fn an_offline_sign_out_reaches_the_server_once_it_is_back() {
    let mut scenario = signed_out_offline();
    run_a_while(&mut scenario);
    assert!(logouts(&scenario).is_empty());

    scenario.api.set_offline(false);
    run_a_while(&mut scenario);

    assert_eq!(uploads(&scenario), vec![(OLD_TOKEN.to_string(), 1)]);
    scenario.assert_notify_count(1);
    assert_eq!(logouts(&scenario), vec![OLD_TOKEN]);
}

// CORE-039, CORE-016: the same after a restart, with the try made on startup,
// as for iOS, where nothing ticks while signed out. A second restart sends
// nothing more.
#[test]
fn an_offline_sign_out_survives_a_restart() {
    let scenario = signed_out_offline();
    let dir = scenario.state_dir_path().to_path_buf();

    let still_offline =
        Scenario::authenticated_with_state_dir_configured(dir.clone(), T0 + RETRY_MS, |_, api| {
            api.set_offline(true)
        });
    assert!(still_offline.api.state().unreachable_calls > 0);

    let restarted = Scenario::authenticated_with_state_dir_at(dir.clone(), T0 + 2 * RETRY_MS);
    assert_eq!(uploads(&restarted), vec![(OLD_TOKEN.to_string(), 1)]);
    restarted.assert_notify_count(1);
    assert_eq!(logouts(&restarted), vec![OLD_TOKEN]);

    let mut again = Scenario::authenticated_with_state_dir_at(dir, T0 + 3 * RETRY_MS);
    run_a_while(&mut again);
    assert!(again.api.state().api_base_urls.is_empty());
}

// CORE-009, CORE-039: online, signing out replies before anything is sent, and
// the next tick sends the queue and then the logout.
#[test]
fn an_online_sign_out_sends_the_queue_and_then_the_logout() {
    let mut scenario = held_scenario();
    scenario.queue_upload(dev("still queued"));
    let queued = queued_events(&scenario).len() as u32;
    let uploaded = uploads(&scenario).len();
    let calls = scenario.api.state().api_base_urls.len();

    scenario.logout().unwrap();
    assert!(calls_since(&scenario, calls).is_empty());
    // Not even a locked screen holds it back.
    scenario.platform.set_locked_or_screensaver(true);
    scenario.tick();

    assert_eq!(
        calls_since(&scenario, calls),
        ["get_device_settings", "upload_batch", "logout"]
    );
    assert_eq!(
        uploads(&scenario)[uploaded..],
        [(OLD_TOKEN.to_string(), queued)]
    );
    run_a_while(&mut scenario);
    assert_eq!(calls_since(&scenario, calls).len(), 3, "nothing goes twice");
}

// CORE-009: signing out with nothing queued only sends the logout, and signing
// out while signed out sends nothing.
#[test]
fn a_sign_out_with_nothing_queued_only_sends_the_logout() {
    let mut scenario = Scenario::authenticated();
    let calls = scenario.api.state().api_base_urls.len();
    scenario.logout().unwrap();
    scenario.at_t(T0).tick();
    scenario.logout().unwrap();
    run_a_while(&mut scenario);
    assert_eq!(calls_since(&scenario, calls), ["logout"]);
}

// CORE-039, CORE-014: a loop stopped right after the sign-out, as on Android,
// still sends it.
#[test]
fn a_loop_stopped_right_after_the_sign_out_still_sends_it() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(T0).queue_upload(dev("still queued"));
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());
        scenario.daemon.logout().expect("signs out");
        scenario.daemon.request_stop();
        handle.join().expect("loop stops cleanly");
    });
    assert_eq!(logouts(&scenario), vec![OLD_TOKEN]);
    let sent: u32 = uploads(&scenario).iter().map(|(_, count)| count).sum();
    assert!(sent >= 1);
}

// CORE-039, BATCH-002: a queue longer than one try goes out over several, all
// of it before the logout.
#[test]
fn a_long_queue_goes_out_in_batches_before_the_logout() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(T0).api.set_offline(true);
    for i in 0..801 {
        scenario.queue_upload(dev(&format!("event {i}")));
    }
    scenario.logout().unwrap();
    scenario.api.set_offline(false);
    let calls = scenario.api.state().api_base_urls.len();

    scenario.tick();
    assert_eq!(uploads(&scenario).len(), 3);
    assert!(logouts(&scenario).is_empty());
    assert_eq!(
        scenario.state().next_wakeup_at_ms,
        T0,
        "the rest is due at once"
    );
    scenario.tick();

    let counts: Vec<u32> = uploads(&scenario).iter().map(|(_, count)| *count).collect();
    assert_eq!(counts, [200, 200, 200, 200, 1]);
    assert_eq!(calls_since(&scenario, calls).last(), Some(&"logout"));
    assert_eq!(logouts(&scenario).len(), 1);
}

// CORE-010, CORE-039, CORE-005: while a sign-out is unsent, the status is that
// of a signed-out device, live and from the file, and nothing new is captured,
// queued or sent.
#[test]
fn an_unsent_sign_out_does_not_look_signed_in() {
    let mut scenario = signed_out_offline();
    let captures = scenario.platform.take_call_count();
    scenario.queue_upload(dev("after the sign-out"));
    scenario.force_capture_now();
    run_a_while(&mut scenario);

    let config = Config::new(
        "https://scenario.invalid",
        "device",
        "platform",
        scenario.state_dir_path().to_path_buf(),
        Duration::from_secs(60),
        Duration::from_secs(60),
    );
    let from_file = status::build(&persisted(&scenario), &config, false);
    for status in [scenario.status(), from_file] {
        assert!(!status.is_authenticated);
        assert_eq!(status.headline, StatusHeadline::SignedOut);
        assert_eq!(status.account_email, None);
        assert_eq!(status.device_id, None);
        assert_eq!(status.device_name, None);
        assert_eq!(status.pending_batch_count, 0);
    }
    assert_eq!(scenario.platform.take_call_count(), captures);

    scenario.api.set_offline(false);
    run_a_while(&mut scenario);
    assert_eq!(uploads(&scenario), vec![(OLD_TOKEN.to_string(), 1)]);
}

// CORE-039, CORE-020: a failed try backs off, and the loop wakes for the next.
#[test]
fn a_failed_try_backs_off_and_schedules_the_next() {
    let mut scenario = signed_out_offline();
    let next = scenario.state().next_wakeup_at_ms;
    assert!(
        (T0 + 1_000..T0 + 1_250).contains(&next),
        "the first wait is 1 second: {}",
        next - T0
    );
    let tries = scenario.api.state().unreachable_calls;
    scenario.at_t(next - 1).tick();
    assert_eq!(scenario.api.state().unreachable_calls, tries);
    scenario.at_t(next).tick();
    assert_eq!(scenario.api.state().unreachable_calls, tries + 1);
}

// CORE-039, CORE-035: signing back in as the same device before the sign-out
// was sent keeps its queue, sends it once with the new token, and never sends
// the logout, which would come after the sign-in.
#[test]
fn signing_back_in_as_the_same_device_takes_the_queue_over() {
    let mut scenario = signed_out_offline();
    scenario.api.set_offline(false);
    {
        let mut api = scenario.api.state();
        api.default_device_id = OLD_DEVICE.into();
        api.default_refresh_token = "new-token".into();
    }
    let calls = scenario.api.state().api_base_urls.len();
    scenario.login("scenario@example.org", "x", None).unwrap();
    assert_eq!(
        calls_since(&scenario, calls),
        ["register_device"],
        "nothing goes out first, so the server can say when it last heard"
    );
    scenario.tick();
    run_a_while(&mut scenario);

    scenario.assert_notify_count(1);
    assert!(logouts(&scenario).is_empty());
    assert!(
        uploads(&scenario)
            .iter()
            .all(|(token, _)| token == "new-token")
    );
    assert!(scenario.status().is_authenticated);
}

// CORE-039: signing in to another account, or to another server that happens to
// use the same device id, leaves the old sign-out to go out on its own server
// with its own token, and the new session signed in.
#[test]
fn signing_in_elsewhere_keeps_both_sessions_apart() {
    for server in [None, Some("https://virtue.example.org/api")] {
        let mut scenario = signed_out_offline();
        scenario.api.set_offline(false);
        scenario.api.state().default_refresh_token = "new-token".into();
        match server {
            None => scenario.login("other@example.org", "x", None).unwrap(),
            Some(url) => {
                scenario.api.state().default_device_id = OLD_DEVICE.into();
                scenario.api.program_resolve_server(Ok(ChosenServer {
                    api_base_url: url.into(),
                    web_app_url: None,
                }));
                scenario
                    .login_to_server("other@example.org", "x", url)
                    .unwrap()
            }
        };
        run_a_while(&mut scenario);

        scenario.assert_notify_count(1);
        assert_eq!(logouts(&scenario), vec![OLD_TOKEN]);
        let from_old: Vec<u32> = uploads(&scenario)
            .into_iter()
            .filter(|(token, _)| token == OLD_TOKEN)
            .map(|(_, count)| count)
            .collect();
        assert_eq!(from_old, [1]);
        assert!(uploads(&scenario).iter().any(|(t, _)| t == "new-token"));
        let logout_server = scenario
            .api
            .state()
            .api_base_urls
            .iter()
            .find(|(call, _)| *call == "logout")
            .cloned();
        assert_eq!(logout_server, Some(("logout", None)));
        assert!(scenario.status().is_authenticated);
        assert_eq!(
            scenario.status().account_email.as_deref(),
            Some("other@example.org")
        );
    }
}

// CORE-039: a second sign-out before the first was sent loses neither.
#[test]
fn two_unsent_sign_outs_both_go_out() {
    let mut scenario = signed_out_offline();
    scenario.api.set_offline(false);
    scenario.api.state().default_refresh_token = "second-token".into();
    scenario.login("other@example.org", "x", None).unwrap();
    scenario.api.set_offline(true);
    scenario.logout().unwrap();
    run_a_while(&mut scenario);
    assert!(logouts(&scenario).is_empty());

    scenario.api.set_offline(false);
    run_a_while(&mut scenario);
    assert_eq!(logouts(&scenario), [OLD_TOKEN, "second-token"]);
}

// CORE-039: a session the server has already ended is dropped at whichever
// call says so, and nothing more is sent.
#[test]
fn a_rejected_token_ends_the_retries() {
    type Reject = fn(&Scenario);
    let cases: [(Reject, usize); 3] = [
        (
            |s| {
                s.api.program_get_device_settings(Err(invalid_session()));
            },
            1,
        ),
        (|s| s.api.program_batch(Err(invalid_session())), 2),
        (
            |s| {
                s.api
                    .state()
                    .logout_responses
                    .push_back(Err(invalid_session()));
            },
            3,
        ),
    ];
    for (reject, expected_calls) in cases {
        let mut scenario = signed_out_offline();
        scenario.api.set_offline(false);
        let calls = scenario.api.state().api_base_urls.len();
        reject(&scenario);
        run_a_while(&mut scenario);
        assert_eq!(calls_since(&scenario, calls).len(), expected_calls);
    }
}

// CORE-009: a device the server rejected has no logout to send.
#[test]
fn a_rejected_device_sends_no_logout() {
    let mut scenario = Scenario::authenticated();
    scenario.api.program_batch(Err(invalid_session()));
    scenario.queue_upload(dev("rejected")).flush_batch_now();
    scenario.at_t(T0).tick();
    assert!(!scenario.status().is_authenticated);
    run_a_while(&mut scenario);
    assert!(logouts(&scenario).is_empty());
}

// CORE-039: a logout that fails after the queue went out is retried alone.
#[test]
fn a_failed_logout_does_not_send_the_queue_again() {
    let mut scenario = signed_out_offline();
    scenario.api.set_offline(false);
    scenario
        .api
        .state()
        .logout_responses
        .push_back(Err(CoreError::http_status(503, "down")));
    run_a_while(&mut scenario);
    scenario.assert_batch_upload_count(1);
    scenario.assert_notify_count(1);
    assert_eq!(logouts(&scenario).len(), 2, "one failed, one accepted");
}

// CORE-039: events the server keeps refusing hold the logout back for 20 tries
// at most, and time spent offline does not count towards them.
#[test]
fn refused_events_do_not_hold_the_logout_back_for_good() {
    let mut scenario = signed_out_offline();
    for _ in 0..30 {
        scenario.advance(RETRY_MS).tick();
    }
    scenario.api.set_offline(false);
    for _ in 0..20 {
        scenario
            .api
            .program_batch(Err(CoreError::http_status(400, "no")));
    }
    for _ in 0..19 {
        scenario.advance(RETRY_MS).tick();
    }
    assert!(logouts(&scenario).is_empty());
    scenario.advance(RETRY_MS).tick();
    assert_eq!(logouts(&scenario), [OLD_TOKEN]);
    run_a_while(&mut scenario);
    scenario.assert_batch_upload_count(20);
    assert_eq!(logouts(&scenario).len(), 1);
}
