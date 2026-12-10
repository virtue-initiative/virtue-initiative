//! Stopped monitoring (CORE-033): a user stop lasts until the user resumes,
//! signs in or signs out, and a stopped daemon records nothing of its own
//! but still uploads what is queued. Driven through the `Scenario` DSL.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test stopped
#![cfg(feature = "testing")]

mod common;

use common::*;
use virtue_core::CoreError;
use virtue_core::testing::Scenario;

const HOUR_MS: i64 = 60 * 60 * 1_000;

/// A held scenario that has recorded a user stop and ticked once, so the
/// stop's own `user_stop` has gone out.
fn stopped_scenario(source: &str) -> Scenario {
    let mut scenario = held_scenario();
    scenario.at_t(T0 + 1_000).note_user_stop(source).tick();
    hold_batches(&mut scenario);
    scenario
}

/// Restarts from `previous`'s state directory with the server reachable.
fn restart(previous: &Scenario, now_ms: i64) -> Scenario {
    restart_with(previous, now_ms, |_, _| {})
}

/// Ticks every hour for `hours` hours, starting an hour after `from_ms`.
fn tick_hourly(scenario: &mut Scenario, from_ms: i64, hours: i64) {
    for hour in 1..=hours {
        scenario.at_t(from_ms + hour * HOUR_MS).tick();
    }
}

// CORE-033, CORE-022: starting while stopped stays stopped, sends no
// user_start and captures nothing.
#[test]
fn starting_while_stopped_stays_stopped_and_captures_nothing() {
    let first = stopped_scenario("cli_daemon_stop");

    let mut second = restart(&first, T0 + HOUR_MS);
    tick_hourly(&mut second, T0 + HOUR_MS, 6);

    let status = second.status();
    assert!(status.monitoring_stopped);
    assert_eq!(status.monitoring_stopped_at_ms, Some(T0 + 1_000));
    assert_eq!(second.platform.take_call_count(), 0, "no screenshot taken");
    assert_eq!(queued_count(&second, "user_start"), 0);
    assert_eq!(queued_count(&second, "screenshot_skipped"), 0);
    assert_eq!(upload_total(&second), 0, "nothing new to upload");
}

// CORE-033, CORE-006: a stopped daemon sends no heartbeat, however long it
// stays stopped.
#[test]
fn no_heartbeat_while_stopped() {
    let mut scenario = stopped_scenario("tray_stop_monitoring");
    let uploads = upload_total(&scenario);

    tick_hourly(&mut scenario, T0, 3 * 24);

    assert_eq!(queued_count(&scenario, "heartbeat"), 0);
    assert_eq!(
        upload_total(&scenario),
        uploads,
        "nothing sent while stopped"
    );
}

// CORE-033, CORE-011: a user_stop recorded but not yet sent is uploaded by
// the next start, which stays stopped.
#[test]
fn a_queued_user_stop_is_uploaded_while_stopped() {
    let mut first = held_scenario();
    // Recorded, but the daemon stopped before any tick could send it.
    first.at_t(T0 + 1_000).note_user_stop("mac_app_stop");
    assert!(first.api.state().notify_calls.is_empty());

    let mut second = restart(&first, T0 + HOUR_MS);
    second.tick();

    let api = second.api.state();
    assert_eq!(api.notify_calls.len(), 1);
    assert_eq!(api.notify_calls[0].payload.event_type, "user_stop");
    drop(api);
    assert!(second.status().monitoring_stopped);
}

// CORE-033: a user_stop that fails to upload is retried while stopped.
#[test]
fn a_user_stop_that_failed_to_upload_is_retried_while_stopped() {
    let mut scenario = held_scenario();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("api unreachable".into())));
    scenario
        .at_t(T0 + 1_000)
        .note_user_stop("cli_daemon_stop")
        .tick();
    assert!(
        scenario.status().pending_batch_count > 0,
        "the upload failed"
    );

    tick_hourly(&mut scenario, T0, 2);

    assert_eq!(scenario.status().pending_batch_count, 0);
    assert_eq!(scenario.status().pending_hash_count, 0);
    assert!(scenario.status().monitoring_stopped);
}

// CORE-033, CORE-022: a resume ends the stop, sends user_start and brings
// capture back.
#[test]
fn a_resume_ends_the_stop() {
    let first = stopped_scenario("mac_app_stop");
    let mut second = restart(&first, T0 + HOUR_MS);
    second.tick();

    second.at_t(T0 + 2 * HOUR_MS).note_user_start().tick();

    let status = second.status();
    assert!(!status.monitoring_stopped);
    assert_eq!(status.monitoring_stopped_at_ms, None);
    assert_eq!(second.api.state().notify_calls.len(), 0);
    assert_eq!(second.platform.take_call_count(), 1);
    assert!(
        persisted(&second).lifecycle.stopped_source.is_none(),
        "nothing of the old stop is kept"
    );
}

// CORE-033, CORE-008: signing in ends a stop.
#[test]
fn signing_in_ends_the_stop() {
    let mut scenario = stopped_scenario("cli_daemon_stop");
    let captures = scenario.platform.take_call_count();

    scenario
        .login("me@example.org", "secret", None)
        .expect("login succeeds");
    scenario.at_t(T0 + HOUR_MS).tick();

    assert!(!scenario.status().monitoring_stopped);
    assert_eq!(scenario.status().monitoring_stopped_at_ms, None);
    assert_eq!(
        scenario.platform.take_call_count(),
        captures + 1,
        "capture is back"
    );
}

// CORE-033, CORE-009: signing out ends a stop.
#[test]
fn signing_out_ends_the_stop() {
    let mut scenario = stopped_scenario("cli_daemon_stop");

    scenario.logout().expect("logout succeeds");

    assert!(!scenario.status().monitoring_stopped);
    assert!(!persisted(&scenario).lifecycle.monitoring_stopped);
}

// CORE-022, CORE-033: a resume limited to one source ends only a stop from
// that source, as Android's accessibility service does on reconnecting.
#[test]
fn a_resume_after_one_source_leaves_other_stops_in_place() {
    for (stopped_by, resumed) in [("accessibility_off", true), ("android_pause_button", false)] {
        let mut scenario = stopped_scenario(stopped_by);

        scenario.note_user_start_after("accessibility_off").tick();

        assert_eq!(
            !scenario.status().monitoring_stopped,
            resumed,
            "stopped by {stopped_by}"
        );
        assert_eq!(
            queued_count(&scenario, "user_start"),
            usize::from(resumed),
            "stopped by {stopped_by}"
        );
    }
}

// CORE-021, CORE-033: a forced capture while stopped takes no screenshot but
// still sends what is queued.
#[test]
fn a_forced_capture_while_stopped_takes_no_screenshot() {
    let mut scenario = stopped_scenario("tray_stop_monitoring");
    let captures = scenario.platform.take_call_count();
    scenario.queue_upload(dev("waiting"));

    scenario.at_t(T0 + HOUR_MS).force_capture_now().tick();

    assert_eq!(scenario.platform.take_call_count(), captures);
    assert_eq!(queued_count(&scenario, "dev"), 0, "the queue was flushed");
}

// CORE-033, CORE-029: no DNS filter check runs while stopped.
#[test]
fn no_dns_filter_check_while_stopped() {
    let mut scenario = stopped_scenario("cli_daemon_stop");
    scenario.set_dns_filter_domain(Some("blocked.example"));

    tick_hourly(&mut scenario, T0, 3);

    assert!(scenario.dns.lookups().is_empty());
}

// CORE-033, CORE-006: system login and logout times are not reported while
// stopped.
#[test]
fn no_session_events_while_stopped() {
    let mut scenario = stopped_scenario("cli_daemon_stop");
    scenario.platform.set_last_login(Some(T0 + HOUR_MS));
    scenario.platform.set_last_logout(Some(T0 + HOUR_MS / 2));

    tick_hourly(&mut scenario, T0, 3);

    assert_eq!(queued_count(&scenario, "system_login"), 0);
    assert_eq!(queued_count(&scenario, "system_logout"), 0);
}

// CORE-010: the status reports the stop and when it began.
#[test]
fn the_status_reports_the_stop() {
    let mut scenario = held_scenario();
    let status = scenario.status();
    assert!(!status.monitoring_stopped);
    assert_eq!(status.monitoring_stopped_at_ms, None);

    scenario.at_t(T0 + 5_000).note_user_stop("test");

    let status = scenario.status();
    assert!(status.monitoring_stopped);
    assert_eq!(status.monitoring_stopped_at_ms, Some(T0 + 5_000));
}

/// `previous`'s state file rewritten as a client before CORE-033 saved it:
/// state version 1, with a stop that has no source or start time.
fn save_as_legacy_stop(previous: &Scenario) {
    let path = previous.state_dir_path().join("event_state.json");
    let mut saved: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    saved["version"] = 1.into();
    let lifecycle = saved["lifecycle"].as_object_mut().unwrap();
    lifecycle.insert("monitoring_stopped".into(), true.into());
    lifecycle.remove("stopped_source");
    lifecycle.remove("stopped_at_ms");
    std::fs::write(&path, saved.to_string()).unwrap();
}

// CORE-033, CORE-016: a stop saved before stops had a source stays stopped
// after the upgrade, sends nothing, and is tagged as a stop of its own.
#[test]
fn a_legacy_stop_stays_stopped_after_the_upgrade() {
    let first = stopped_scenario("cli_daemon_stop");
    save_as_legacy_stop(&first);

    let mut second = restart(&first, T0 + HOUR_MS);
    tick_hourly(&mut second, T0 + HOUR_MS, 3);

    assert!(second.status().monitoring_stopped);
    assert_eq!(second.platform.take_call_count(), 0, "no screenshot taken");
    assert_eq!(queued_count(&second, "user_start"), 0);
    let saved = persisted(&second);
    assert_eq!(saved.version, virtue_core::DAEMON_STATE_VERSION);
    assert_eq!(
        saved.lifecycle.stopped_source.as_deref(),
        Some("legacy_stop")
    );
}

// CORE-033, CORE-022: a legacy stop is not ended by a resume limited to
// another source, such as Accessibility coming back on, but a normal resume
// ends it.
#[test]
fn a_legacy_stop_ends_only_with_a_normal_resume() {
    let first = stopped_scenario("android_pause_button");
    save_as_legacy_stop(&first);
    let mut second = restart(&first, T0 + HOUR_MS);

    second.note_user_start_after("accessibility_off").tick();
    assert!(second.status().monitoring_stopped);
    assert_eq!(queued_count(&second, "user_start"), 0);

    second.at_t(T0 + 2 * HOUR_MS).note_user_start().tick();
    assert!(!second.status().monitoring_stopped);
    assert_eq!(queued_count(&second, "user_start"), 1);
    assert_eq!(second.platform.take_call_count(), 1, "capture is back");
}
