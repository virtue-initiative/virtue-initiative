//! Behavioral scenario tests using the `Scenario` DSL.
//!
//! Each scenario uses `virtue_core::testing::Scenario` to drive a fully
//! assembled `Daemon` through a sequence of ticks without real HTTP, real
//! screenshots, real random draws, or wall-clock time.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test scenarios

mod common;

use common::upload_total;
use virtue_core::module::upload::Upload;
use virtue_core::testing::Scenario;
use virtue_core::{CoreError, Reply, Request, StatusSkipReason, UploadKind};

// ── Basic unauthenticated loop ────────────────────────────────────────────────

// CORE-005, CORE-010: an unauthenticated daemon uploads nothing and reports it.
#[test]
fn fresh_unauthenticated_service_loops_cleanly_with_no_uploads() {
    let mut scenario = Scenario::new();

    scenario
        .at_t(0)
        .tick()
        .at_t(60_000)
        .tick()
        .at_t(120_000)
        .tick();

    let status = scenario.status();
    assert!(status.is_running);
    assert!(!status.is_authenticated);
    scenario.assert_batch_upload_count(0).assert_notify_count(0);
}

// ── Screenshots ────────────────────────────────────────────────────────────────

// CORE-003: screenshot cadence.
#[test]
fn screenshot_taken_immediately_on_first_loop() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(0).tick();
    let has_upload = upload_total(&scenario) > 0;
    assert!(
        has_upload,
        "expected at least one upload after first authenticated tick"
    );
}

// CORE-003: screenshot cadence.
#[test]
fn screenshot_not_retaken_before_interval_elapses() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = Some(60_000));
    let uploads_before = upload_total(&scenario);

    scenario.at_t(30_000).tick();

    let uploads_after = upload_total(&scenario);
    assert_eq!(
        uploads_after, uploads_before,
        "no new uploads expected before the drawn screenshot time"
    );
}

// CORE-003: screenshot cadence.
#[test]
fn screenshot_retaken_after_interval() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(30_000);
        s.upload.last_batch_at_ms = Some(0);
    });

    scenario.at_t(60_001).tick();

    let has_upload = upload_total(&scenario) > 0;
    assert!(has_upload, "expected screenshot upload once due");
}

// ── User-initiated stop (unrelated to the late-wakeup model, preserved) ────────

// CORE-011: note_user_stop sends an immediate alert.
#[test]
fn user_stop_emits_high_risk_upload() {
    let mut scenario = Scenario::authenticated();
    scenario.note_user_stop("test");
    scenario.at_t(0).tick();
    assert!(
        !scenario.api.state().notify_calls.is_empty(),
        "expected an immediate notification for UserStop alert"
    );
}

// CORE-002, CORE-033: a restart while stopped is not reported, and resuming
// an hour later excuses the stopped time.
#[test]
fn a_stop_excuses_a_restart_and_the_time_until_the_resume() {
    let mut scenario1 = Scenario::authenticated();
    scenario1.at_t(0).tick(); // establishes a schedule
    scenario1.note_user_stop("test");
    scenario1.at_t(100).tick();
    assert!(scenario1.state().lifecycle.monitoring_stopped);

    let state_dir = scenario1.state_dir_path().to_path_buf();

    // The process restarts: a fresh `Daemon::new` via a fresh `Scenario`,
    // exactly like a real relaunch. The stop is still in force.
    let mut scenario2 = Scenario::authenticated_with_state_dir(state_dir);
    assert!(scenario2.state().lifecycle.monitoring_stopped);
    scenario2.at_t(1_800_000).tick();

    // The user resumes an hour after the old schedule.
    scenario2.at_t(3_600_000).note_user_start().tick();

    assert!(!scenario2.state().lifecycle.monitoring_stopped);
    assert!(
        scenario2.state().lifecycle.late_wakeups.is_empty(),
        "the gap caused by a legitimate user stop must not be reported as a missed wakeup"
    );
}

// ── Late-wakeup model (CORE-002) ─────────────────────────────────

// CORE-002: tamper detection.
#[test]
fn late_wakeup_over_two_minutes_triggers_alert() {
    let mut scenario = Scenario::authenticated();
    // First tick establishes a scheduled `next_wakeup_at_ms`.
    scenario.at_t(0).tick();
    let expected = scenario.state().next_wakeup_at_ms;

    // Wake up 130s later than scheduled: over the 2-minute single-wakeup threshold.
    scenario.at_t(expected + 130_000).tick();

    // CORE-002: cleared after the alert is sent, to prevent duplicates.
    assert!(
        scenario.state().lifecycle.late_wakeups.is_empty(),
        "expected the late wakeups array to be cleared after alerting"
    );
    let has_upload = upload_total(&scenario) > 0;
    assert!(
        has_upload,
        "late-wakeup alert should be recorded via the upload pipeline"
    );
}

// CORE-002: tamper detection.
#[test]
fn late_wakeup_near_login_is_excused() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(0).tick();
    let expected = scenario.state().next_wakeup_at_ms;
    let late_at = expected + 70_000;

    scenario.platform.set_last_login(Some(late_at));
    scenario.at_t(late_at).tick();

    assert!(
        scenario.state().lifecycle.late_wakeups.is_empty(),
        "a wakeup near a system login must be excused, not recorded"
    );
}

// CORE-002: tamper detection.
#[test]
fn lifecycle_disabled_never_records_or_alerts_regardless_of_lateness() {
    // Mirrors IosPlatformHooks::lifecycle_enabled() -> false.
    let mut scenario = Scenario::authenticated();
    scenario.platform.set_lifecycle_enabled(false);
    scenario.at_t(0).tick();
    let expected = scenario.state().next_wakeup_at_ms;

    // Wildly late — would easily cross the 2-minute single-wakeup threshold
    // if the check ran at all.
    scenario.at_t(expected + 10 * 60_000).tick();

    assert!(
        scenario.state().lifecycle.late_wakeups.is_empty(),
        "lifecycle_enabled(false) must skip the late-wakeup check entirely"
    );
}

// ── Repeated restart detection (CORE-019) ─────────────────────────────────

fn has_repeated_restarts_notify(scenario: &Scenario) -> bool {
    scenario
        .api
        .state()
        .notify_calls
        .iter()
        .any(|call| call.payload.event_type == "repeated_restarts")
}

/// Whether a `RepeatedRestarts` event is sitting queued in `scenario`'s
/// persisted upload state -- catches an incorrect early enqueue even before
/// any tick has flushed it out to a notify call.
fn has_pending_repeated_restarts_event(scenario: &Scenario) -> bool {
    scenario
        .state()
        .upload
        .pending_entries()
        .into_iter()
        .any(|e| matches!(e.event, UploadKind::RepeatedRestarts { .. }))
}

// CORE-019: repeated restart detection.
#[test]
fn twenty_restarts_within_ten_minutes_triggers_a_repeated_restarts_alert() {
    // Every constructed `Scenario` must be kept alive: `Scenario::Drop`
    // removes its `state_dir`, so reassigning/dropping an old one mid-loop
    // would wipe out the shared directory the next restart depends on.
    let mut scenarios = vec![Scenario::authenticated()]; // restart #1, at t=0
    let state_dir = scenarios[0].state_dir_path().to_path_buf();

    // 18 more restarts (2..=19), each 10s apart, well within the 10-minute
    // window -- still below the 20-restart threshold.
    for i in 1..19 {
        scenarios.push(Scenario::authenticated_with_state_dir_at(
            state_dir.clone(),
            i * 10_000,
        ));
    }
    assert!(
        !has_pending_repeated_restarts_event(scenarios.last().unwrap()),
        "19 restarts must not yet alert"
    );

    // The 20th restart crosses the threshold.
    let mut last = Scenario::authenticated_with_state_dir_at(state_dir, 19 * 10_000);
    last.at_t(19 * 10_000).tick();
    assert!(
        has_repeated_restarts_notify(&last),
        "the 20th restart within the window should trigger an immediate alert"
    );
    assert!(last.state().lifecycle.restart_times.is_empty());
}

// CORE-019: repeated restart detection.
#[test]
fn restarts_spaced_more_than_ten_minutes_apart_never_alert() {
    let mut scenarios = vec![Scenario::authenticated()];
    let state_dir = scenarios[0].state_dir_path().to_path_buf();

    // 25 restarts, each ~11 minutes apart -- never more than one within the
    // rolling 10-minute window at a time.
    for i in 1..25 {
        let mut next =
            Scenario::authenticated_with_state_dir_at(state_dir.clone(), i * 11 * 60_000);
        next.at_t(i * 11 * 60_000).tick();
        scenarios.push(next);
    }
    assert!(!scenarios.iter().any(has_repeated_restarts_notify));
}

// Each `Scenario` has its own fresh `MockApiClient`, so `notify_calls`
// counts don't accumulate across restarts -- what matters is whether the
// *specific* restart that crosses the threshold fires its own notify.

// CORE-019: repeated restart detection.
#[test]
fn a_second_burst_within_the_cooldown_does_not_alert_twice() {
    let mut scenarios = vec![Scenario::authenticated()];
    let state_dir = scenarios[0].state_dir_path().to_path_buf();

    for i in 1..19 {
        scenarios.push(Scenario::authenticated_with_state_dir_at(
            state_dir.clone(),
            i * 10_000,
        ));
    }
    let mut first_burst_last =
        Scenario::authenticated_with_state_dir_at(state_dir.clone(), 19 * 10_000);
    first_burst_last.at_t(19 * 10_000).tick();
    assert!(
        has_repeated_restarts_notify(&first_burst_last),
        "the first burst should alert"
    );

    // A second burst of 20 restarts starting a few minutes later -- still
    // within the 30-minute cooldown from the first alert.
    let base = 19 * 10_000 + 60_000;
    for i in 0..19 {
        scenarios.push(Scenario::authenticated_with_state_dir_at(
            state_dir.clone(),
            base + i * 10_000,
        ));
    }
    let mut second_burst_last =
        Scenario::authenticated_with_state_dir_at(state_dir, base + 19 * 10_000);
    second_burst_last.at_t(base + 19 * 10_000).tick();

    assert!(
        !has_repeated_restarts_notify(&second_burst_last),
        "a second threshold-crossing within the cooldown must not send another alert"
    );
}

// CORE-019: repeated restart detection.
#[test]
fn a_burst_after_the_cooldown_expires_alerts_again() {
    let mut scenarios = vec![Scenario::authenticated()];
    let state_dir = scenarios[0].state_dir_path().to_path_buf();

    for i in 1..19 {
        scenarios.push(Scenario::authenticated_with_state_dir_at(
            state_dir.clone(),
            i * 10_000,
        ));
    }
    let mut first_burst_last =
        Scenario::authenticated_with_state_dir_at(state_dir.clone(), 19 * 10_000);
    first_burst_last.at_t(19 * 10_000).tick();
    assert!(
        has_repeated_restarts_notify(&first_burst_last),
        "the first burst should alert"
    );

    // A second burst starting well after the 30-minute cooldown has elapsed.
    let base = 19 * 10_000 + 31 * 60_000;
    for i in 0..19 {
        scenarios.push(Scenario::authenticated_with_state_dir_at(
            state_dir.clone(),
            base + i * 10_000,
        ));
    }
    let mut second_burst_last =
        Scenario::authenticated_with_state_dir_at(state_dir, base + 19 * 10_000);
    second_burst_last.at_t(base + 19 * 10_000).tick();

    assert!(
        has_repeated_restarts_notify(&second_burst_last),
        "a burst occurring after the cooldown expires should alert again"
    );
}

// ── CaptureAvailability ─────────────────────────────────────────────────────────

fn force_screenshot_due(scenario: &mut Scenario) {
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = None);
}

// CORE-006: capture_failed after repeated capture failures.
#[test]
fn four_capture_failures_below_threshold_no_upload() {
    let mut scenario = Scenario::authenticated();
    for _ in 0..4 {
        scenario
            .platform
            .queue_screenshot(Err(CoreError::CommandFailed("boom".into())));
    }
    for i in 0..4 {
        force_screenshot_due(&mut scenario);
        scenario.at_t((i + 1) * 1_000).tick();
    }
    assert_eq!(
        upload_total(&scenario),
        0,
        "4 failures < threshold, no upload expected"
    );
}

// CORE-006: capture_failed after repeated capture failures.
#[test]
fn five_capture_failures_triggers_upload() {
    let mut scenario = Scenario::authenticated();
    for _ in 0..5 {
        scenario
            .platform
            .queue_screenshot(Err(CoreError::CommandFailed("boom".into())));
    }
    for i in 0..5 {
        force_screenshot_due(&mut scenario);
        scenario.at_t((i + 1) * 1_000).tick();
    }
    assert!(
        upload_total(&scenario) > 0,
        "5 failures == threshold should trigger an upload"
    );
}

// ── Forced capture ───────────────────────────────────────────────────────────

// CORE-021: force_capture_now.
#[test]
fn forced_capture_uploads_immediately_bypassing_interval_and_dedup() {
    let mut scenario = Scenario::authenticated();
    // Establish a schedule and an uploaded fingerprint so a normal tick
    // right now would neither be due nor pass the fingerprint diff gate.
    scenario.at_t(0).tick();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(1_000_000_000);
    });
    let uploads_before = upload_total(&scenario);

    scenario.at_t(1_000).force_capture_now().tick();

    let uploads_after = upload_total(&scenario);
    assert!(
        uploads_after > uploads_before,
        "forced capture should upload even though the interval hasn't elapsed"
    );
    assert_eq!(
        scenario.state().screenshot.next_screenshot_at_ms,
        Some(1_000_000_000),
        "forced capture must not disturb the normal capture schedule"
    );
}

// CORE-021, CORE-013: a forced capture flushes its batch.
#[test]
fn forced_capture_flushes_the_batch_without_waiting_for_the_interval() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(0));

    scenario.at_t(1_000).force_capture_now().tick();

    assert!(
        !scenario.api.state().batch_uploads.is_empty(),
        "forced capture should flush the batch immediately rather than waiting for the batch interval"
    );
}

// CORE-015, CORE-021, CORE-030: with no loop, a ForceCapture request
// captures and uploads in the one tick that applies it, and says so.
#[test]
fn a_force_capture_without_a_loop_captures_uploads_and_replies() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(0).tick();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(1_000_000_000);
        s.upload.last_batch_at_ms = Some(0);
    });
    let batches_before = scenario.api.state().batch_uploads.len();

    scenario.at_t(1_000);
    let reply = scenario.daemon.handle_once(Request::ForceCapture);

    assert!(
        scenario.api.state().batch_uploads.len() > batches_before,
        "the forced capture should capture and flush a batch even though neither is due"
    );
    match reply {
        Reply::Captured { outcome, .. } => assert_eq!(outcome, "uploaded"),
        other => panic!("expected Captured, got {other:?}"),
    }
}

// ── Upload: batching ──────────────────────────────────────────────────────────

// CORE-005, CORE-012: a queued event waits for the batch interval.
#[test]
fn low_risk_upload_queued_until_batch_interval() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(0));
    scenario.queue_upload(Upload {
        risk: 0.0,
        kind: UploadKind::Dev {
            title: "test-event".into(),
            details: None,
        },
    });
    scenario.at_t(30_000).tick();
    assert!(
        !scenario.state().upload.pending_batch_events.is_empty(),
        "a low-risk event should be queued for the next batch"
    );
    assert_eq!(
        scenario.api.state().batch_uploads.len(),
        0,
        "batch should not flush before the 60 s interval"
    );
}

// CORE-005: batches wait for the batch interval.
#[test]
fn batch_flushed_after_interval() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(0));
    scenario.queue_upload(Upload {
        risk: 0.0,
        kind: UploadKind::Dev {
            title: "test-event".into(),
            details: None,
        },
    });
    scenario.at_t(30_000).tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 0);
    scenario.at_t(60_000).tick();
    assert!(
        !scenario.api.state().batch_uploads.is_empty(),
        "batch should flush after 60 s interval"
    );
}

// CORE-009: logout clears the queue and replies without uploading it. The
// tick after it does that (CORE-039, `tests/sign_out.rs`).
#[test]
fn logout_clears_pending_state() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(0));
    scenario.queue_upload(Upload {
        risk: 0.0,
        kind: UploadKind::Dev {
            title: "pending-event".into(),
            details: None,
        },
    });
    scenario.at_t(30_000).tick();
    assert_eq!(
        scenario.api.state().batch_uploads.len(),
        0,
        "precondition: batch not yet flushed"
    );

    scenario.logout().expect("logout must succeed");
    assert!(
        scenario.state().upload.pending_batch_events.is_empty(),
        "pending batch events should leave the queue on logout"
    );
    assert_eq!(
        scenario.api.state().batch_uploads.len(),
        0,
        "logout must not wait for an upload"
    );
}

// ── State persistence ─────────────────────────────────────────────────────────

// CORE-016: state survives a restart.
#[test]
fn screenshot_state_survives_restart() {
    // Create first service, backdate the schedule so the next screenshot is
    // due well in the future.
    let mut scenario1 = Scenario::authenticated();
    scenario1.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = Some(60_000));
    scenario1.at_t(0).tick(); // persists the seeded state via a no-op tick
    let state_dir = scenario1.state_dir_path().to_path_buf();

    // Second service loads the persisted state and should not take a new
    // screenshot at t=30_000 because the drawn time (60_000) hasn't arrived.
    let mut scenario2 = Scenario::authenticated_with_state_dir(state_dir);
    let uploads_before = upload_total(&scenario2);
    scenario2.at_t(30_000).tick();
    let uploads_after = upload_total(&scenario2);

    // scenario1 must stay alive until scenario2 is done so the state_dir isn't deleted.
    drop(scenario1);

    assert_eq!(
        uploads_after, uploads_before,
        "no new uploads expected when the screenshot schedule hasn't elapsed after restart"
    );
}

/// The `version` recorded in a scenario's saved state file.
fn saved_version(scenario: &Scenario) -> u64 {
    let saved: serde_json::Value =
        virtue_core::read_state(&scenario.state_dir_path().join("event_state.json"));
    saved["version"].as_u64().unwrap()
}

/// A signed-in scenario's state directory, with its state file's `version`
/// set to `version`. Keep the returned scenario alive while the directory is
/// in use.
fn state_dir_saved_at_version(version: u64) -> (Scenario, std::path::PathBuf) {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(0).tick();
    let state_dir = scenario.state_dir_path().to_path_buf();
    let path = state_dir.join("event_state.json");
    let mut saved: serde_json::Value = virtue_core::read_state(&path);
    saved["version"] = version.into();
    virtue_core::store_state(&path, &saved).unwrap();
    (scenario, state_dir)
}

// CORE-016: a state file from an older client is saved with the current
// version, through a tick, a `tick_once` and a logout.
#[test]
fn an_older_state_file_is_saved_with_the_current_version() {
    let current = u64::from(virtue_core::DAEMON_STATE_VERSION);
    let (older, state_dir) = state_dir_saved_at_version(0);

    let scenario = Scenario::authenticated_with_state_dir(state_dir.clone());
    scenario.daemon.tick_once();
    assert_eq!(saved_version(&scenario), current, "after tick_once");

    let mut scenario = Scenario::authenticated_with_state_dir(state_dir);
    scenario.at_t(1_000).tick();
    assert_eq!(saved_version(&scenario), current, "after a tick");
    scenario.logout().unwrap();
    assert_eq!(saved_version(&scenario), current, "after a logout");

    drop(older);
}

// CORE-016: a state file from a newer client keeps its version, so a later
// upgrade back to that client doesn't run its upgrade steps again.
#[test]
fn a_newer_state_file_keeps_its_version() {
    let newer = u64::from(virtue_core::DAEMON_STATE_VERSION) + 1;
    let (original, state_dir) = state_dir_saved_at_version(newer);

    let scenario = Scenario::authenticated_with_state_dir(state_dir.clone());
    scenario.daemon.tick_once();
    assert_eq!(saved_version(&scenario), newer, "after tick_once");

    let mut scenario = Scenario::authenticated_with_state_dir(state_dir);
    scenario.at_t(1_000).tick();
    assert_eq!(saved_version(&scenario), newer, "after a tick");

    drop(original);
}

// ── Status page data (CORE-010 / CORE-018) ────────────────────────────────────

// CORE-010, CORE-018: status reports capture data.
#[test]
fn status_reports_the_account_device_and_last_screenshot_after_a_capture() {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(1_000).tick();

    let status = scenario.status();
    assert!(status.is_authenticated);
    assert_eq!(
        status.account_email.as_deref(),
        Some("scenario@example.org")
    );
    assert_eq!(status.device_name.as_deref(), Some("scenario device"));
    // One wrapping key (the owner's own) means no partners yet.
    assert_eq!(status.partner_count, Some(0));
    assert_eq!(status.last_screenshot_attempt_at_ms, Some(1_000));
    assert_eq!(status.last_screenshot_at_ms, Some(1_000));
    assert_eq!(status.last_skip_reason, None);
    assert!(status.capture_interval_seconds > 0);
    assert!(!status.api_base_url.is_empty());
}

// CORE-010, CORE-018: status reports capture data.
#[test]
fn status_reports_a_skip_reason_when_the_screen_is_locked() {
    let mut scenario = Scenario::authenticated();
    scenario.platform.set_locked_or_screensaver(true);
    scenario.at_t(1_000).tick();

    let status = scenario.status();
    assert_eq!(
        status.last_skip_reason,
        Some(StatusSkipReason::LockedOrScreensaver)
    );
    assert_eq!(
        status.last_skip_message.as_deref(),
        Some("Screen locked or screensaver active")
    );
    assert_eq!(status.last_screenshot_attempt_at_ms, Some(1_000));
    assert_eq!(status.last_screenshot_at_ms, None);

    // Unlocking and capturing clears the reason rather than leaving it stale.
    scenario.platform.set_locked_or_screensaver(false);
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = None);
    scenario.at_t(2_000).tick();
    assert_eq!(scenario.status().last_skip_reason, None);
}

// CORE-018: recent errors are retained across a restart.
#[test]
fn status_reports_recent_upload_errors_and_they_survive_a_restart() {
    let mut scenario = Scenario::authenticated();
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("server down".into())));
    scenario.with_state_mut(|s| s.upload.last_batch_at_ms = None);
    scenario.at_t(1_000).tick();

    let status = scenario.status();
    let error = status
        .recent_errors
        .first()
        .expect("a failed batch upload should be recorded");
    assert_eq!(error.context, "batch_upload");
    assert!(
        error.message.contains("server down"),
        "unexpected message: {}",
        error.message
    );
    assert!(status.pending_batch_count > 0);

    // The ring is persisted, so a daemon that has just restarted can still
    // explain why it is behind (CORE-018).
    let state_dir = scenario.state_dir_path().to_path_buf();
    let mut restarted = Scenario::authenticated_with_state_dir(state_dir);
    let after_restart = restarted.status();
    drop(scenario);
    assert_eq!(
        after_restart
            .recent_errors
            .first()
            .map(|e| e.context.clone()),
        Some("batch_upload".to_string())
    );
}

// ── Wakeup scheduling (CORE-020) ──────────────────────────────────────────────

/// Seeds a state where one screenshot is waiting on the next batch: the
/// post-login proof batches are done and a batch just landed at 10s, so the
/// next one isn't due until 70s (the scenario batch interval is 60s).
fn scenario_with_batch_waiting_on_interval() -> Scenario {
    let mut scenario = Scenario::authenticated();
    scenario.at_t(0).tick();
    scenario.with_state_mut(|s| {
        s.upload.post_login_proof_batches_remaining = 0;
        s.upload.force_flush = false;
        s.upload.bypass_lock = false;
        s.upload.last_batch_at_ms = Some(10_000);
        s.screenshot.next_screenshot_at_ms = Some(20_000);
    });
    scenario.at_t(20_000).tick();
    assert!(
        !scenario.state().upload.pending_batch_events.is_empty(),
        "the screenshot should be waiting for the next batch"
    );
    scenario
}

// CORE-020: wakeup scheduling.
/// Regression test: a batch waiting out its interval used to schedule the
/// next wakeup for "now", so `run_forever` ran full ticks back-to-back until
/// the interval elapsed.
#[test]
fn batch_waiting_on_its_interval_does_not_schedule_an_immediate_wakeup() {
    let scenario = scenario_with_batch_waiting_on_interval();
    let next = scenario.state().next_wakeup_at_ms;
    assert!(next > 20_000, "next wakeup {next} should be in the future");
    assert!(
        next <= 70_000,
        "next wakeup {next} should be no later than the batch deadline"
    );
}

// CORE-020: wakeup scheduling.
/// A due batch held by the screen-lock gate can't make progress until the
/// screen unlocks, which no timer predicts — it must not spin the loop.
#[test]
fn due_batch_held_by_screen_lock_does_not_schedule_an_immediate_wakeup() {
    let mut scenario = scenario_with_batch_waiting_on_interval();
    scenario.platform.set_locked_or_screensaver(true);
    scenario.at_t(100_000).tick();

    let state = scenario.state();
    assert!(!state.upload.pending_batch_events.is_empty());
    assert!(
        state.next_wakeup_at_ms > 100_000,
        "next wakeup {} should wait for the next screenshot draw",
        state.next_wakeup_at_ms
    );
}

// ── Signing back in as the same device ───────────────────────────────────────

fn sent_device_ids(scenario: &Scenario) -> Vec<Option<String>> {
    scenario
        .api
        .state()
        .register_device_calls
        .iter()
        .map(|call| call.device_id.clone())
        .collect()
}

// CORE-035, CORE-008: after a logout the next login sends the id the last one
// got, and the server's answer keeps that id.
#[test]
fn login_after_logout_reuses_the_device_id() {
    let mut scenario = Scenario::new();
    scenario.login("me@example.org", "secret", None).unwrap();
    scenario.logout().unwrap();
    let id = scenario.login("me@example.org", "secret", None).unwrap();

    assert_eq!(
        sent_device_ids(&scenario),
        vec![None, Some("mock-device".to_string())]
    );
    assert_eq!(id, "mock-device");
}

// CORE-035, CORE-017: a state file that cannot be read signs the device out,
// but the remembered id survives and the next login sends it.
#[test]
fn login_after_an_unreadable_state_file_reuses_the_device_id() {
    let mut scenario = Scenario::new();
    scenario.login("me@example.org", "secret", None).unwrap();
    let dir = scenario.state_dir_path().to_path_buf();
    std::fs::write(dir.join("event_state.json"), b"VSTAT-not-a-real-file").unwrap();

    let mut restarted = Scenario::authenticated_with_state_dir(dir);
    assert!(!restarted.status().is_authenticated);
    restarted.login("me@example.org", "secret", None).unwrap();

    assert_eq!(
        sent_device_ids(&restarted),
        vec![Some("mock-device".to_string())]
    );
}

// CORE-035: a first login on an install that remembers nothing sends no id,
// and neither does a login that failed before it.
#[test]
fn a_failed_login_remembers_nothing() {
    let mut scenario = Scenario::new();
    scenario
        .api
        .program_register_device(Err(CoreError::CommandFailed("wrong password".into())));
    assert!(scenario.login("me@example.org", "bad", None).is_err());
    scenario.login("me@example.org", "secret", None).unwrap();

    assert_eq!(sent_device_ids(&scenario), vec![None, None]);
}

// CORE-035: an id is only sent to the server it was remembered for.
#[test]
fn a_different_server_is_not_sent_the_remembered_id() {
    let mut scenario = Scenario::new();
    scenario.login("me@example.org", "secret", None).unwrap();
    scenario.logout().unwrap();
    scenario
        .api
        .program_resolve_server(Ok(virtue_core::model::ChosenServer {
            api_base_url: "https://virtue.example.org/api".into(),
            web_app_url: None,
        }));
    scenario
        .login_to_server("me@example.org", "secret", "virtue.example.org")
        .unwrap();
    assert_eq!(sent_device_ids(&scenario), vec![None, None]);

    // The file holds one device, the latest: it now names the other server's,
    // so the default server is sent none.
    scenario.logout().unwrap();
    scenario.login("me@example.org", "secret", None).unwrap();
    assert_eq!(sent_device_ids(&scenario), vec![None, None, None]);
}

// CORE-035, CORE-009: logout does not touch the remembered id file.
#[test]
fn logout_leaves_the_remembered_device_file() {
    let mut scenario = Scenario::new();
    scenario.login("me@example.org", "secret", None).unwrap();
    let file = scenario.state_dir_path().join("event_state.device");
    let before = std::fs::read(&file).expect("login remembers the device");
    scenario.logout().unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), before);
}
