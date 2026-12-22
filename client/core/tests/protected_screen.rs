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
    Protected,
    CaptureFails,
    Locked,
}

/// Runs one due capture with the screen in state `screen`.
fn capture(scenario: &mut Scenario, screen: Screen) {
    set_up(scenario, screen);
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = None);
    scenario.advance(1_000).tick();
}

fn set_up(scenario: &mut Scenario, screen: Screen) {
    let platform = &scenario.platform;
    platform.set_locked_or_screensaver(matches!(screen, Screen::Locked));
    match screen {
        Screen::Normal => platform.queue_screenshot(Ok(solid_png_screenshot(100))),
        Screen::Protected => platform.queue_screenshot(Err(CoreError::ProtectedScreen)),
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
            "An app blocked screenshots, so this screen could not be captured. \
             Private browsing does this, and so do some banking apps."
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

// CORE-038: later captures of the same stretch are recorded at 0%, and what
// happens in between decides whether the next one alerts again.
#[test]
fn a_stretch_alerts_once_and_only_a_normal_capture_ends_it() {
    use Screen::*;
    let cases: [(&str, &[Screen], usize); 6] = [
        ("still protected", &[Protected, Protected], 1),
        ("a normal capture", &[Normal], 2),
        ("an unchanged screen", &[Normal, Normal], 2),
        ("a locked screen", &[Locked, Locked], 1),
        ("a failed capture", &[CaptureFails], 1),
        ("locked, then normal", &[Locked, Normal], 2),
    ];
    for (name, between, alerts) in cases {
        let mut scenario = held_scenario();
        capture(&mut scenario, Protected);
        assert_eq!(protected_emails(&scenario), 1, "{name}: first alert");
        for screen in between {
            capture(&mut scenario, *screen);
        }
        capture(&mut scenario, Protected);
        assert_eq!(protected_emails(&scenario), alerts, "{name}");
    }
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

// CORE-038, CORE-016: a restart does not start a new stretch.
#[test]
fn a_restart_does_not_end_a_stretch() {
    let mut first = held_scenario();
    capture(&mut first, Screen::Protected);
    assert_eq!(protected_emails(&first), 1);

    let now = first.clock.now_ms() + 1_000;
    let mut second = restart_with(&first, now, |platform, _| {
        platform.queue_screenshot(Err(CoreError::ProtectedScreen));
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
