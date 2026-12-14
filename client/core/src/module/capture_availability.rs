use serde::{Deserialize, Serialize};

use crate::model::UploadKind;
use crate::module::lifecycle::HIGH_RISK_LIFECYCLE_ALERT;
use crate::module::upload::{self, UploadState};

const FAILURE_WINDOW_MS: i64 = 30 * 60 * 1_000;
const FAILURE_THRESHOLD: usize = 5;

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct CaptureAvailabilityState {
    pub recent_failures_ms: Vec<i64>,
    /// Set when the failures reach the threshold, cleared by the next
    /// successful capture (CORE-006, `capture_failing` in CORE-010).
    pub failing: bool,
}

/// Records a successful capture, including one of an unchanged screen.
pub fn note_success(state: &mut CaptureAvailabilityState) {
    state.failing = false;
}

/// Records a screenshot capture failure. Called by `screenshot::commit`.
pub fn note_failure(state: &mut CaptureAvailabilityState, now_ms: i64) {
    state.recent_failures_ms.push(now_ms);
}

/// Phase 3: prune the failure window and alert (then reset) once the
/// threshold is crossed.
pub fn tick(state: &mut CaptureAvailabilityState, upload: &mut UploadState, now_ms: i64) {
    state
        .recent_failures_ms
        .retain(|&t| now_ms - t <= FAILURE_WINDOW_MS);
    if state.recent_failures_ms.len() >= FAILURE_THRESHOLD {
        upload::enqueue(
            upload,
            now_ms,
            HIGH_RISK_LIFECYCLE_ALERT,
            UploadKind::CaptureFailed,
        );
        state.recent_failures_ms.clear();
        state.failing = true;
    }
}

// CORE-006: the capture_failed event after repeated capture failures.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::DeviceCredentials;
    use crate::module::lifecycle::risk_percent;

    #[allow(clippy::field_reassign_with_default)]
    fn authenticated_upload() -> UploadState {
        let mut upload = UploadState::default();
        upload.device_credentials = Some(DeviceCredentials {
            device_id: "d".into(),
            refresh_token: "r".into(),
            server: None,
        });
        upload
    }

    #[test]
    fn four_failures_below_threshold_no_upload() {
        let mut state = CaptureAvailabilityState::default();
        let mut upload = authenticated_upload();
        for _ in 0..4 {
            note_failure(&mut state, 1_000);
        }
        tick(&mut state, &mut upload, 1_000);
        assert!(upload.pending_batch_events.is_empty());
    }

    #[test]
    fn fifth_failure_triggers_capture_failed_upload() {
        let mut state = CaptureAvailabilityState::default();
        let mut upload = authenticated_upload();
        for _ in 0..5 {
            note_failure(&mut state, 1_000);
        }
        tick(&mut state, &mut upload, 1_000);
        let event = upload
            .pending_entries()
            .into_iter()
            .find(|e| matches!(e.event, UploadKind::CaptureFailed))
            .expect("capture_failed event");
        assert_eq!(
            risk_percent(event.risk.unwrap_or(0.0)),
            80,
            "capture_failed is high risk"
        );
        assert!(
            state.recent_failures_ms.is_empty(),
            "should reset after alerting"
        );
    }

    #[test]
    fn old_failures_age_out_of_the_window() {
        let mut state = CaptureAvailabilityState::default();
        let mut upload = authenticated_upload();
        for _ in 0..4 {
            note_failure(&mut state, 0);
        }
        // Past the 30-minute window: the old failures should be pruned before
        // a 5th (fresh) failure is evaluated.
        note_failure(&mut state, FAILURE_WINDOW_MS + 60_000);
        tick(&mut state, &mut upload, FAILURE_WINDOW_MS + 60_000);
        assert!(upload.pending_batch_events.is_empty());
    }
}
