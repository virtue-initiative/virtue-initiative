//! Protected screens (CORE-038): a capture the platform reports as blocked by
//! an app is an event for partners, not a picture. Driven through the
//! `Scenario` DSL.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test protected_screen
#![cfg(feature = "testing")]

mod common;

use common::*;
use virtue_core::testing::Scenario;
use virtue_core::testing::fixtures::solid_png_screenshot;
use virtue_core::{CoreError, StatusSkipReason};

/// Where a scripted capture finds the screen.
#[derive(Clone, Copy)]
enum Screen {
    Normal,
    /// A picture that differs from `Normal`.
    Changed,
    /// A web browser blocks screenshots.
    Protected,
    /// Another app does, such as a banking app.
    OtherAppProtected,
    CaptureFails,
    Locked,
    /// The phone was locked while the platform was still checking.
    NothingToCapture,
}

const MIN_MS: i64 = 60_000;

/// Runs one due capture a second later with the screen in state `screen`.
fn capture(scenario: &mut Scenario, screen: Screen) {
    capture_after(scenario, 1_000, screen);
}

fn capture_after(scenario: &mut Scenario, delay_ms: i64, screen: Screen) {
    set_up(scenario, screen);
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = None);
    scenario.advance(delay_ms).tick();
}

fn set_up(scenario: &mut Scenario, screen: Screen) {
    let platform = &scenario.platform;
    platform.set_locked_or_screensaver(matches!(screen, Screen::Locked));
    match screen {
        Screen::Normal => platform.queue_screenshot(Ok(solid_png_screenshot(100))),
        Screen::Changed => platform.queue_screenshot(Ok(solid_png_screenshot(220))),
        Screen::NothingToCapture => platform.queue_screenshot(Err(CoreError::NothingToCapture)),
        Screen::Protected => {
            platform.queue_screenshot(Err(CoreError::ProtectedScreen { browser: true }))
        }
        Screen::OtherAppProtected => {
            platform.queue_screenshot(Err(CoreError::ProtectedScreen { browser: false }))
        }
        Screen::CaptureFails => {
            platform.queue_screenshot(Err(CoreError::CommandFailed("boom".into())))
        }
        Screen::Locked => {}
    }
}

/// The emails partners were sent about a protected screen.
fn protected_emails(scenario: &Scenario) -> usize {
    scenario
        .api
        .state()
        .notify_calls
        .iter()
        .filter(|call| call.payload.event_type == "protected_screen")
        .count()
}

/// The rounded risk percent of each waiting `protected_screen` event.
fn queued_risks(scenario: &Scenario) -> Vec<i64> {
    queued_events(scenario)
        .iter()
        .filter(|e| e.kind == "protected_screen")
        .map(|e| (e.risk.expect("risk") * 100.0).round() as i64)
        .collect()
}

// CORE-038, CORE-005: the first protected capture emails partners at once,
// with no picture and no skip, and in words that blame nobody.
#[test]
fn a_protected_screen_alerts_partners_at_once_without_a_picture() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Normal);
    // Send the pictures so far, so only the protected capture's are counted.
    scenario.flush_batch_now().tick();
    hold_batches(&mut scenario);
    let screenshots = |s: &Scenario| -> u32 {
        let api = s.api.state();
        api.batch_uploads
            .iter()
            .map(|b| b.batch.screenshot_count)
            .sum()
    };
    let before = screenshots(&scenario);

    capture(&mut scenario, Screen::Protected);

    let api = scenario.api.state();
    assert_eq!(api.notify_calls.len(), 1, "emailed at once");
    let payload = &api.notify_calls[0].payload;
    assert_eq!(payload.event_type, "protected_screen");
    assert_eq!((payload.risk * 100.0).round(), 90.0);
    assert_eq!(payload.title.as_deref(), Some("Protected screen."));
    assert_eq!(
        payload.details.as_deref(),
        Some(
            "A web browser blocked screenshots, so this screen could not be captured. \
             Private browsing does this, and some password and payment screens do too."
        )
    );
    drop(api);
    assert_eq!(screenshots(&scenario), before, "no picture went up");

    let status = scenario.status();
    assert_eq!(
        status.last_skip_reason,
        Some(StatusSkipReason::ProtectedScreen)
    );
    assert_eq!(
        status.last_screenshot_attempt_at_ms,
        Some(scenario.clock.now_ms())
    );
    assert_ne!(status.last_screenshot_at_ms, Some(scenario.clock.now_ms()));
    assert!(status.recent_errors.is_empty(), "not an error");
}

// CORE-038: what happens after a protected capture, and how long after it,
// decides whether the next one alerts again. The last picture uploaded before
// the stretch is a `Normal` one, so a `Normal` inside it is an unchanged screen.
#[test]
fn only_a_capture_ten_minutes_later_ends_a_stretch() {
    use Screen::*;
    const GAP: i64 = 10 * MIN_MS;
    let cases: [(&str, &[(i64, Screen)], usize); 14] = [
        ("still protected", &[(GAP, Protected)], 1),
        ("a picture at 10 minutes", &[(GAP, Changed)], 2),
        ("a picture sooner", &[(GAP - 1, Changed)], 1),
        ("an unchanged screen at 10 minutes", &[(GAP, Normal)], 2),
        ("an unchanged screen sooner", &[(GAP - 1, Normal)], 1),
        (
            "measured from the last protected capture",
            &[(GAP, Protected), (GAP - 1, Changed)],
            1,
        ),
        (
            "a picture sooner, then one later",
            &[(MIN_MS, Changed), (GAP, Normal)],
            2,
        ),
        ("a locked screen", &[(GAP, Locked), (GAP, Locked)], 1),
        ("nothing to capture", &[(GAP, NothingToCapture)], 1),
        ("a failed capture", &[(GAP, CaptureFails)], 1),
        (
            "another app does not extend it",
            &[(GAP - 1, OtherAppProtected), (1, Changed)],
            2,
        ),
        (
            "another app does not end it",
            &[(GAP, OtherAppProtected)],
            1,
        ),
        (
            "locked, then a picture",
            &[(GAP, Locked), (1_000, Changed)],
            2,
        ),
        ("only time", &[], 1),
    ];
    for (name, between, alerts) in cases {
        let mut scenario = held_scenario();
        capture(&mut scenario, Normal);
        capture(&mut scenario, Protected);
        assert_eq!(protected_emails(&scenario), 1, "{name}: first alert");
        for (delay_ms, screen) in between {
            capture_after(&mut scenario, *delay_ms, *screen);
        }
        let delay_ms = if between.is_empty() { GAP } else { 1_000 };
        capture_after(&mut scenario, delay_ms, Protected);
        assert_eq!(protected_emails(&scenario), alerts, "{name}");
    }
}

// CORE-038: a picture in the middle of a stretch is still uploaded.
#[test]
fn a_picture_during_a_stretch_is_uploaded() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Normal);
    capture(&mut scenario, Screen::Protected);
    hold_batches(&mut scenario);
    let before = queued_count(&scenario, "screenshot");
    capture(&mut scenario, Screen::Changed);
    assert_eq!(queued_count(&scenario, "screenshot"), before + 1);
}

// CORE-038: a clock that reads earlier than the last protected capture can't
// keep a stretch open for good.
#[test]
fn a_clock_set_back_does_not_silence_alerts() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Protected);
    let future = scenario.clock.now_ms() + 365 * DAY_MS;
    scenario.with_state_mut(|s| s.screenshot.last_protected_at_ms = Some(future));
    capture(&mut scenario, Screen::Normal);
    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 2);
}

// CORE-038, CORE-027: a correction of the clock moves the last protected
// capture with it, so it doesn't end the stretch.
#[test]
fn a_clock_correction_does_not_end_a_stretch() {
    let first = held_scenario();
    let start = first.clock.now_ms() + 30_000;
    let mut second = restart_with(&first, start, |platform, api| {
        offline(platform, api);
        platform.set_system_clock_offset(DAY_MS);
    });
    capture(&mut second, Screen::Protected);
    assert_eq!(protected_emails(&second), 1);
    reach_server(&mut second);
    assert_eq!(second.state().last_tick_at_ms, Some(second.clock.now_ms()));

    capture(&mut second, Screen::Changed);
    capture(&mut second, Screen::Protected);
    assert_eq!(protected_emails(&second), 1);
}

// CORE-038, CORE-009: signing out ends a stretch, however recent it is.
#[test]
fn a_sign_out_ends_a_stretch() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Protected);
    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 1);
    scenario.logout().expect("logout");
    scenario
        .login("me@example.org", "secret", None)
        .expect("login");
    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 2);
}

// CORE-038, CORE-006: a phone locked during the platform's check leaves no
// entry, is no failure, and does not end the stretch.
#[test]
fn nothing_to_capture_is_no_failure() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Protected);
    hold_batches(&mut scenario);
    let events = queued_events(&scenario).len();
    for _ in 0..8 {
        capture(&mut scenario, Screen::NothingToCapture);
    }
    assert_eq!(queued_events(&scenario).len(), events);
    assert!(!scenario.status().capture_failing);
    let state = scenario.state();
    assert!(state.capture_availability.recent_failures_ms.is_empty());
    assert!(state.screenshot.last_protected_at_ms.is_some());
}

// CORE-038: every protected capture leaves an entry, so partners can see how
// long the stretch lasted.
#[test]
fn every_capture_of_a_stretch_is_recorded() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Protected);
    hold_batches(&mut scenario);
    for _ in 0..3 {
        capture(&mut scenario, Screen::Protected);
    }
    assert_eq!(queued_risks(&scenario), [0, 0, 0]);
    assert_eq!(queued_count(&scenario, "screenshot_skipped"), 0);
}

// CORE-038: another app, such as a banking app, leaves an entry and no picture,
// emails nobody, and doesn't use up the alert of a browser that follows.
#[test]
fn another_app_is_recorded_without_an_alert() {
    let mut scenario = held_scenario();
    let pictures = queued_count(&scenario, "screenshot");
    capture(&mut scenario, Screen::OtherAppProtected);
    assert_eq!(queued_risks(&scenario), [0]);
    assert_eq!(queued_count(&scenario, "screenshot"), pictures);
    assert_eq!(queued_count(&scenario, "screenshot_skipped"), 0);
    assert_eq!(protected_emails(&scenario), 0);
    assert_eq!(
        scenario.status().last_skip_reason,
        Some(StatusSkipReason::ProtectedScreen)
    );

    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 1);
}

// CORE-038, CORE-016: a restart does not start a new stretch.
#[test]
fn a_restart_does_not_end_a_stretch() {
    let mut first = held_scenario();
    capture(&mut first, Screen::Protected);
    assert_eq!(protected_emails(&first), 1);

    let now = first.clock.now_ms() + 1_000;
    let mut second = restart_with(&first, now, |platform, _| {
        platform.queue_screenshot(Err(CoreError::ProtectedScreen { browser: true }));
    });
    capture(&mut second, Screen::Protected);
    assert_eq!(protected_emails(&second), 0);
}

// CORE-038, CORE-033: pausing and resuming does not start a new stretch.
#[test]
fn a_pause_does_not_end_a_stretch() {
    let mut scenario = held_scenario();
    capture(&mut scenario, Screen::Protected);
    scenario.note_user_stop("android_app_pause").tick();
    scenario.note_user_start();
    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 1);
}

// CORE-038, CORE-006: protected captures are not failures, however many.
#[test]
fn protected_captures_never_count_as_failures() {
    let mut scenario = held_scenario();
    for _ in 0..8 {
        capture(&mut scenario, Screen::Protected);
    }
    hold_batches(&mut scenario);
    assert!(!scenario.status().capture_failing);
    assert!(
        scenario
            .api
            .state()
            .notify_calls
            .iter()
            .all(|call| call.payload.event_type != "capture_failed")
    );
    assert!(
        scenario
            .state()
            .capture_availability
            .recent_failures_ms
            .is_empty()
    );
}

// CORE-038, CORE-021: a forced capture alerts and belongs to the same stretch.
#[test]
fn a_forced_capture_follows_the_same_rules() {
    let mut scenario = held_scenario();
    for _ in 0..2 {
        set_up(&mut scenario, Screen::Protected);
        scenario.advance(1_000).force_capture_now().tick();
    }
    capture(&mut scenario, Screen::Protected);
    assert_eq!(protected_emails(&scenario), 1);
}
