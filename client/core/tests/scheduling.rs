//! Wakeup scheduling (CORE-020), forced capture (CORE-021) and captures after a
//! high rating (CORE-037), driven through
//! the `Scenario` DSL.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test scheduling
#![cfg(feature = "testing")]

mod common;

use std::time::Duration;

use common::*;
use virtue_core::testing::Scenario;
use virtue_core::testing::fixtures::solid_png_screenshot;
use virtue_core::{CoreError, Reply, Request};

const BATCH_INTERVAL_MS: i64 = 60_000;

// ── The wakeup is the earliest pending timer ─────────────────────────────────

// CORE-020: the wakeup is the earliest of the next screenshot, heartbeat and batch interval.
#[test]
fn the_wakeup_is_the_earliest_of_the_screenshot_heartbeat_and_batch_timers() {
    // Offsets from the tick time of each timer: the next screenshot draw, the
    // next heartbeat, and the end of the pending batch's interval.
    struct Timers {
        name: &'static str,
        screenshot: i64,
        heartbeat: i64,
        batch: i64,
    }
    let cases = [
        Timers {
            name: "the screenshot draw is earliest",
            screenshot: 20_000,
            heartbeat: 40_000,
            batch: 30_000,
        },
        Timers {
            name: "the batch interval ending is earliest",
            screenshot: 50_000,
            heartbeat: 40_000,
            batch: 30_000,
        },
        Timers {
            name: "the heartbeat is earliest",
            screenshot: 50_000,
            heartbeat: 10_000,
            batch: 30_000,
        },
    ];

    for case in &cases {
        let mut scenario = Scenario::authenticated();
        scenario.with_state_mut(|s| {
            s.screenshot.next_screenshot_at_ms = Some(T0 + case.screenshot);
            s.heartbeat.last_heartbeat_ms = T0 + case.heartbeat - DAY_MS;
            s.upload.last_batch_at_ms = Some(T0 + case.batch - BATCH_INTERVAL_MS);
        });
        // One event that has to wait for the batch interval to end.
        scenario.queue_upload(dev("waiting for the batch"));
        scenario.at_t(T0).tick();

        assert_eq!(
            scenario.state().upload.pending_batch_events.len(),
            1,
            "{}: the event should be waiting for its batch",
            case.name
        );
        let earliest = case.screenshot.min(case.heartbeat).min(case.batch);
        assert_eq!(wakeup(&scenario), T0 + earliest, "{}", case.name);
    }
}

// CORE-020: a batch retry backoff expiring is a wakeup time.
#[test]
fn a_batch_retry_backoff_expiring_sets_the_wakeup() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = Some(T0 + 500_000));
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("api down".into())));
    scenario.queue_upload(dev("batch me"));
    scenario.at_t(T0).tick();

    let state = scenario.state();
    let retry_at = state.upload.batch_backoff.next_attempt_at_ms;
    assert!(
        retry_at > T0,
        "the failed batch must not be retried at once"
    );
    assert!(retry_at < T0 + 500_000);
    assert_eq!(state.upload.pending_batch_events.len(), 1);
    assert_eq!(state.next_wakeup_at_ms, retry_at);
}

// CORE-020: a full batch left over after a tick is due immediately.
#[test]
fn events_left_over_after_a_full_batch_make_the_wakeup_immediate() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(T0 + 500_000);
        s.upload.last_batch_at_ms = Some(FAR_FUTURE);
    });
    // The queue is over two batches, so one batch's worth is left after a tick.
    for i in 0..450 {
        scenario.queue_upload(dev(&format!("event {i}")));
    }
    scenario.at_t(T0).tick();

    let state = scenario.state();
    assert_eq!(state.upload.pending_batch_events.len(), 250);
    assert_eq!(state.next_wakeup_at_ms, T0);
}

// CORE-020: a forced batch that failed to upload is next due when its backoff expires.
#[test]
fn a_forced_flush_that_failed_is_retried_when_its_backoff_expires_not_at_the_interval() {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(T0 + 500_000);
        s.upload.last_batch_at_ms = Some(T0);
    });
    scenario
        .api
        .program_batch(Err(CoreError::CommandFailed("api down".into())));
    scenario.queue_upload(dev("flush me"));
    scenario.at_t(T0 + 1_000).flush_batch_now().tick();

    // The interval has not elapsed (it ends at T0 + 60 s), but the forced
    // batch can be retried as soon as its backoff ends, which is sooner.
    let state = scenario.state();
    assert_eq!(state.upload.pending_batch_events.len(), 1);
    let retry_at = state.upload.batch_backoff.next_attempt_at_ms;
    assert!(retry_at < T0 + BATCH_INTERVAL_MS);
    assert_eq!(state.next_wakeup_at_ms, retry_at);
}

// ── Held work does not pull the wakeup earlier ───────────────────────────────

// CORE-020: work held by a condition no timer clears does not move the wakeup earlier.
#[test]
fn held_work_waits_for_the_next_screenshot_draw_instead_of_pulling_the_wakeup_earlier() {
    let draw = T0 + 500_000;
    let mut failures = Vec::new();

    let cases: Vec<(&str, Scenario)> = vec![
        ("a queued event held while the screen is locked", {
            let mut s = Scenario::authenticated();
            s.with_state_mut(|st| st.screenshot.next_screenshot_at_ms = Some(draw));
            s.platform.set_locked_or_screensaver(true);
            s.queue_upload(dev("held by the lock"));
            s
        }),
        ("a due batch held while the screen is locked", {
            let mut s = Scenario::authenticated();
            s.with_state_mut(|st| {
                st.screenshot.next_screenshot_at_ms = Some(draw);
                st.upload.last_batch_at_ms = Some(T0 - 1_000);
            });
            s.queue_upload(dev("batch held by the lock"));
            // Queued while unlocked; the batch interval ends at T0 + 59 s.
            s.at_t(T0).tick();
            s.platform.set_locked_or_screensaver(true);
            s.at_t(T0 + 70_000);
            s
        }),
        ("a pending batch with no device settings", {
            let mut s = Scenario::authenticated();
            s.with_state_mut(|st| {
                st.screenshot.next_screenshot_at_ms = Some(draw);
                st.upload.settings = None;
            });
            s.queue_upload(dev("batch with nowhere to go"));
            s
        }),
        ("queued events with no device credentials", {
            let mut s = Scenario::authenticated();
            s.with_state_mut(|st| st.screenshot.next_screenshot_at_ms = Some(draw));
            s.queue_upload(dev("event with no credentials"));
            s.with_state_mut(|st| st.upload.device_credentials = None);
            s
        }),
    ];

    for (name, mut scenario) in cases {
        let now = scenario.clock.now_ms().max(T0);
        scenario.at_t(now).tick();

        let state = scenario.state();
        let held = state.upload.pending_batch_events.len();
        if held == 0 {
            failures.push(format!("{name}: precondition failed, nothing was held"));
        }
        if state.next_wakeup_at_ms != draw {
            failures.push(format!(
                "{name}: wakeup {} should be the screenshot draw {draw} (now {now})",
                state.next_wakeup_at_ms
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

// ── The loop does not tick before the wakeup ─────────────────────────────────

// CORE-020: the loop does not run a tick before the wakeup time, even though it wakes up.
#[test]
fn the_loop_wakes_without_ticking_until_the_wakeup_time_is_reached() {
    let scenario = held_scenario();
    let wake = wakeup(&scenario);
    let ticked_at = scenario.state().last_tick_at_ms;
    assert_eq!(ticked_at, Some(T0));
    // 150 ms of real waiting separates the loop from the wakeup time.
    scenario.clock.set(wake - 150);

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());

        // The loop wakes several times in this span and finds nothing due.
        std::thread::sleep(Duration::from_millis(700));
        assert_eq!(
            scenario.state().last_tick_at_ms,
            ticked_at,
            "no tick may run before the wakeup time"
        );

        scenario.clock.set(wake);
        let ticked = eventually(|| scenario.state().last_tick_at_ms == Some(wake));

        scenario.daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
        assert!(ticked, "a tick should run once the wakeup time is reached");
    });
}

// CORE-020: a client request that was applied runs a tick before the wakeup time.
#[test]
fn an_applied_client_request_ticks_before_the_wakeup_time() {
    let scenario = held_scenario();
    let wake = wakeup(&scenario);
    // Far enough from the wakeup that only the request can cause a tick.
    scenario.clock.set(wake - 30_000);

    std::thread::scope(|scope| {
        let handle = scope.spawn(|| scenario.daemon.run_forever());

        scenario.daemon.flush_batch_now();
        let ticked = eventually(|| scenario.state().last_tick_at_ms == Some(wake - 30_000));

        scenario.daemon.request_stop();
        handle.join().expect("loop must stop cleanly");
        assert!(ticked, "applying a request should run a tick");
    });
}

// ── Forced capture (CORE-021) ────────────────────────────────────────────────

/// An authenticated scenario with a batch waiting out its interval and the next
/// scheduled capture far away, so only a forced capture can take a screenshot.
fn scenario_with_a_batch_waiting() -> Scenario {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| {
        s.screenshot.next_screenshot_at_ms = Some(FAR_FUTURE);
        s.upload.last_batch_at_ms = Some(T0);
    });
    scenario.queue_upload(dev("waiting for the batch"));
    scenario.at_t(T0 + 1_000).tick();
    assert_eq!(scenario.state().upload.pending_batch_events.len(), 1);
    assert!(scenario.api.state().batch_uploads.is_empty());
    scenario
}

// CORE-021: a forced capture still honors the locked gate, yet its batch is still flushed.
#[test]
fn a_forced_capture_while_locked_takes_no_screenshot_but_still_flushes_the_batch() {
    let mut scenario = scenario_with_a_batch_waiting();
    scenario.platform.set_locked_or_screensaver(true);

    scenario.at_t(T0 + 2_000).force_capture_now().tick();

    assert_eq!(scenario.platform.take_call_count(), 0, "no screenshot");
    assert_eq!(queued_count(&scenario, "screenshot"), 0);
    assert_eq!(
        scenario.api.state().batch_uploads.len(),
        1,
        "the batch holding the forced capture is flushed even though the screen is locked"
    );
}

// CORE-021: a forced capture with no loop honors the locked gate the same way.
#[test]
fn a_forced_capture_without_a_loop_while_locked_takes_no_screenshot_but_still_flushes_the_batch() {
    let mut scenario = scenario_with_a_batch_waiting();
    scenario.platform.set_locked_or_screensaver(true);

    scenario.at_t(T0 + 2_000);
    let reply = scenario.daemon.handle_once(Request::ForceCapture);

    assert_eq!(scenario.platform.take_call_count(), 0);
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);
    match reply {
        Reply::Captured { outcome, .. } => assert_eq!(outcome, "not_captured"),
        other => panic!("expected Captured, got {other:?}"),
    }
}

// CORE-021: nothing is captured while logged out, forced or not.
#[test]
fn a_forced_capture_while_logged_out_takes_no_screenshot() {
    let mut scenario = Scenario::new();
    scenario.at_t(T0).force_capture_now().tick();

    assert_eq!(scenario.platform.take_call_count(), 0);
    scenario.assert_batch_upload_count(0);
}

// CORE-021: a forced capture takes a screenshot even if one is not yet due and flushes its batch.
#[test]
fn a_forced_capture_takes_a_screenshot_and_flushes_it_with_the_batch_it_joins() {
    let mut scenario = scenario_with_a_batch_waiting();

    scenario.at_t(T0 + 2_000).force_capture_now().tick();

    assert_eq!(scenario.platform.take_call_count(), 1);
    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 1);
    assert_eq!(
        api.batch_uploads[0].batch.screenshot_count, 1,
        "the batch that went out holds the forced screenshot"
    );
    assert_eq!(api.batch_uploads[0].batch.total_count, 2);
}

// CORE-013: flush_batch_now uploads the current batch without waiting for the interval.
#[test]
fn flush_batch_now_uploads_the_batch_before_the_interval_ends() {
    let mut scenario = scenario_with_a_batch_waiting();

    scenario.at_t(T0 + 2_000).tick();
    assert!(
        scenario.api.state().batch_uploads.is_empty(),
        "interval not over"
    );

    scenario.at_t(T0 + 3_000).flush_batch_now().tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);
}

// ── Captures after a high rating (CORE-037) ──────────────────────────────────

const MINUTE_MS: i64 = 60_000;

/// How far away the next capture is drawn while captures are normal and while
/// they are frequent, given the `Scenario`'s fixed random draw.
const NORMAL_DRAW_MS: i64 = 207_944;
const FREQUENT_DRAW_MS: i64 = 41_589;

/// An authenticated scenario capturing about every 5 minutes, as shipped
/// builds do, whose first capture is due.
fn five_minute_scenario() -> Scenario {
    let mut scenario = Scenario::authenticated();
    scenario
        .set_capture_interval(Duration::from_secs(300))
        .at_t(T0);
    scenario
}

fn next_capture(scenario: &Scenario) -> i64 {
    scenario
        .state()
        .screenshot
        .next_screenshot_at_ms
        .expect("a capture is scheduled")
}

/// Puts something new on the screen, so the next capture is not skipped.
fn change_screen(scenario: &Scenario) {
    let luma = (scenario.platform.take_call_count() % 2 * 200) as u8;
    scenario
        .platform
        .set_default_screenshot(solid_png_screenshot(luma));
}

/// Takes the next scheduled capture, of a changed screen, rated `risk`.
/// Returns how long after it the following one is scheduled.
fn capture_rated(scenario: &mut Scenario, risk: f32) -> i64 {
    let due = next_capture(scenario);
    change_screen(scenario);
    scenario.rate_screenshots(risk).at_t(due).tick();
    next_capture(scenario) - due
}

/// A scenario whose first capture, at [`T0`], was rated 100%.
fn just_flagged_scenario() -> Scenario {
    let mut scenario = five_minute_scenario();
    scenario.rate_screenshots(1.0).tick();
    assert_eq!(next_capture(&scenario), T0 + FREQUENT_DRAW_MS);
    scenario
}

// CORE-037: a screenshot of 90% or more, rounded, makes captures frequent; a lower one does not.
#[test]
fn a_screenshot_rated_90_percent_or_more_makes_captures_frequent() {
    for (risk, expected) in [
        (0.0, NORMAL_DRAW_MS),
        (0.8949, NORMAL_DRAW_MS),
        (0.8951, FREQUENT_DRAW_MS),
        (0.9, FREQUENT_DRAW_MS),
        (1.0, FREQUENT_DRAW_MS),
    ] {
        let mut scenario = five_minute_scenario();
        scenario.rate_screenshots(risk).tick();
        assert_eq!(next_capture(&scenario), T0 + expected, "risk {risk}");
    }
}

// CORE-037, CORE-021: a flagged forced capture brings forward a capture already scheduled.
#[test]
fn a_flagged_forced_capture_pulls_the_scheduled_capture_and_the_wakeup_forward() {
    let mut scenario = five_minute_scenario();
    scenario.rate_screenshots(0.0).tick();
    let now = T0 + 10_000;
    assert!(next_capture(&scenario) > now + 3 * MINUTE_MS);

    change_screen(&scenario);
    scenario
        .rate_screenshots(1.0)
        .at_t(now)
        .force_capture_now()
        .tick();

    assert_eq!(next_capture(&scenario), now + FREQUENT_DRAW_MS);
    assert_eq!(wakeup(&scenario), now + FREQUENT_DRAW_MS);
}

// CORE-037: frequent captures are random and average one minute.
#[test]
fn frequent_captures_are_random_and_average_one_minute() {
    const DRAWS: i64 = 100;
    let mut scenario = just_flagged_scenario();
    let mut delays = Vec::new();
    for i in 0..DRAWS {
        scenario.rng.set_default((i as f64 + 0.5) / DRAWS as f64);
        delays.push(capture_rated(&mut scenario, 1.0));
    }
    let average = delays.iter().sum::<i64>() / DRAWS;
    assert!((average - MINUTE_MS).abs() < 1_000, "average {average} ms");
    assert!(*delays.iter().min().unwrap() < 1_000);
    assert!(*delays.iter().max().unwrap() > 4 * MINUTE_MS);
}

// CORE-037: captures are frequent for 10 minutes, then normal again.
#[test]
fn captures_return_to_normal_10_minutes_after_the_last_high_rating() {
    let mut scenario = just_flagged_scenario();
    // The second high rating, part way through, starts the 10 minutes again.
    for _ in 0..7 {
        assert_eq!(capture_rated(&mut scenario, 0.5), FREQUENT_DRAW_MS);
    }
    let restarted_at = next_capture(&scenario);
    assert_eq!(capture_rated(&mut scenario, 0.95), FREQUENT_DRAW_MS);

    let end = restarted_at + 10 * MINUTE_MS;
    while next_capture(&scenario) < end {
        assert_eq!(capture_rated(&mut scenario, 0.5), FREQUENT_DRAW_MS);
    }
    assert!(end > T0 + 14 * MINUTE_MS);
    assert_eq!(capture_rated(&mut scenario, 0.5), NORMAL_DRAW_MS);
}

// CORE-037, CORE-003: an unchanged screen is still skipped and does not start the 10 minutes again.
#[test]
fn an_unchanged_screen_does_not_keep_captures_frequent() {
    let mut scenario = just_flagged_scenario();
    hold_batches(&mut scenario);
    let end = T0 + 10 * MINUTE_MS;
    let mut skipped = 0;
    while next_capture(&scenario) < end {
        let due = next_capture(&scenario);
        scenario.at_t(due).tick();
        assert_eq!(next_capture(&scenario), due + FREQUENT_DRAW_MS);
        skipped += 1;
    }
    let due = next_capture(&scenario);
    scenario.at_t(due).tick();
    assert_eq!(next_capture(&scenario), due + NORMAL_DRAW_MS);
    assert_eq!(queued_count(&scenario, "screenshot"), 0);
    assert_eq!(queued_count(&scenario, "screenshot_skipped"), skipped + 1);
}

// CORE-037: only a screenshot's rating counts, not another event of the same risk.
#[test]
fn a_high_risk_event_that_is_not_a_screenshot_leaves_the_schedule_alone() {
    let mut scenario = five_minute_scenario();
    scenario.rate_screenshots(0.0).tick();
    let scheduled = next_capture(&scenario);

    scenario
        .at_t(T0 + 1_000)
        .queue_upload(dev_with_risk("not a screenshot", 1.0))
        .tick();
    scenario.note_user_stop("test").tick();
    scenario.note_user_start().tick();

    assert_eq!(next_capture(&scenario), scheduled);
    assert_eq!(capture_rated(&mut scenario, 0.0), NORMAL_DRAW_MS);
    // The same risk on a screenshot does change it.
    assert_eq!(capture_rated(&mut scenario, 1.0), FREQUENT_DRAW_MS);
}

// CORE-037: a normal average below one minute is never slowed down.
#[test]
fn a_build_that_captures_more_often_than_once_a_minute_is_not_slowed_down() {
    let mut scenario = five_minute_scenario();
    scenario.set_capture_interval(Duration::from_secs(15));
    scenario.rate_screenshots(0.0).tick();
    let normal = next_capture(&scenario) - T0;
    assert!(normal < 15_000);
    assert_eq!(capture_rated(&mut scenario, 1.0), normal);
}

// CORE-037, CORE-033: neither a restart nor a stop ends the 10 minutes early, and they run down meanwhile.
#[test]
fn a_restart_or_a_stop_does_not_end_or_extend_the_10_minutes() {
    for (away_ms, expected) in [
        (5 * MINUTE_MS, FREQUENT_DRAW_MS),
        (11 * MINUTE_MS, NORMAL_DRAW_MS),
    ] {
        let mut stopped = just_flagged_scenario();
        stopped.note_user_stop("test").tick();
        change_screen(&stopped);
        stopped.rate_screenshots(0.0).at_t(T0 + away_ms);
        stopped.note_user_start().tick();
        assert_eq!(
            next_capture(&stopped),
            T0 + away_ms + expected,
            "stopped for {away_ms} ms"
        );

        let flagged = just_flagged_scenario();
        let mut restarted = restart_with(&flagged, T0 + away_ms, |_, _| {});
        restarted.set_capture_interval(Duration::from_secs(300));
        change_screen(&restarted);
        restarted.rate_screenshots(0.0).tick();
        assert_eq!(
            next_capture(&restarted),
            T0 + away_ms + expected,
            "restarted after {away_ms} ms"
        );
    }
}

// CORE-037, CORE-009: signing out ends the 10 minutes.
#[test]
fn signing_out_ends_the_10_minutes() {
    let mut scenario = just_flagged_scenario();
    scenario.logout().unwrap();
    scenario
        .login("user@example.org", "password", None)
        .unwrap();
    scenario.rate_screenshots(0.0).at_t(T0 + 1_000).tick();
    assert_eq!(next_capture(&scenario), T0 + 1_000 + NORMAL_DRAW_MS);
}
