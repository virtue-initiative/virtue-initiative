mod batch;

use crate::text;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use batch::BatchBuilder;
// The BATCH-008 vector generator builds its batches with the production
// builder rather than a copy of it.
#[cfg(feature = "testing")]
pub use batch::BatchBuilder as BatchBuilderForTests;
pub(crate) use batch::MAX_BATCH_ITEMS_PER_UPLOAD;

use crate::api::{ApiTransport, UploadedBatchResponse};
use crate::crypto::{CryptoEngine, encode_batch_event};
use crate::error::{CoreError, CoreResult};
use crate::logging::{log_error, log_warning};
use crate::model::{
    BatchRecipient, BatchUpload, DeviceCredentials, DeviceSettings, LogEntry, NotifyPayload,
    UploadKind,
};
use crate::module::lifecycle::risk_percent;

static BATCH_UPLOAD_SUCCESS_COUNT: AtomicU64 = AtomicU64::new(0);

/// Process-lifetime count of successful `POST /d/batch` uploads — not persisted
/// across restarts, just a lightweight always-available tally for platform-side
/// memory diagnostics (see the iOS `virtue_ios_native_batch_upload_count` FFI
/// export).
pub fn batch_upload_count() -> u64 {
    BATCH_UPLOAD_SUCCESS_COUNT.load(Ordering::Relaxed)
}

/// Payload for `Daemon::queue_upload` and the `QueueUpload` request (CORE-030).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Upload {
    pub risk: f32,
    pub kind: UploadKind,
}

pub(crate) const POST_LOGIN_PROOF_BATCH_COUNT: u32 = 3;

const INITIAL_BACKOFF_MS: i64 = 1_000; // 1s
const MAX_BACKOFF_MS: i64 = 20 * 60 * 1_000; // cap at 20 minutes

/// Risk-rating band thresholds mirroring `shared-web/risk.ts` (`getRiskRating`), as whole
/// percents because the web app rounds the score before choosing a level
/// (see `lifecycle::risk_percent`).
const HIGH_RISK_PERCENT: i64 = 70;
const MEDIUM_RISK_PERCENT: i64 = 40;

/// An encoded event awaiting batch upload, paired with its risk so the batch
/// upload can report how many high/medium-risk events it carries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PendingBatchEvent {
    pub ts: i64,
    pub risk: f32,
    pub encoded: Vec<u8>,
    /// Whether the source event was `UploadKind::Screenshot`, so the batch upload
    /// can report `event_counts.screenshot` without decoding `encoded`.
    #[serde(default)]
    pub is_screenshot: bool,
    /// Alert-email metadata, set when the event's risk is at the `EXTRA_HIGH_RISK` level (see `is_extra_high_risk`) at
    /// enqueue time. Rides with this event into the batch it's uploaded in — never
    /// sent standalone. (State files from before 0.1.11 also hold a `seq` here, which
    /// is ignored.)
    #[serde(default)]
    pub notify: Option<NotifyPayload>,
}

/// Builds the notification payload for a high-risk event.
fn build_notify_payload(entry: &LogEntry) -> NotifyPayload {
    let value = serde_json::to_value(&entry.event).unwrap_or(serde_json::Value::Null);
    let event_type = value
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("event")
        .to_string();
    // The email's words have to be neutral, and the event has no data to
    // take them from (CORE-038).
    if matches!(entry.event, UploadKind::ProtectedScreen) {
        return NotifyPayload {
            ts: entry.ts,
            event_type,
            risk: entry.risk.unwrap_or(0.0),
            title: Some(text::CORE_PROTECTED_SCREEN_TITLE.to_string()),
            details: Some(
                "A web browser blocked screenshots, so this screen could not be captured. \
                 Private browsing does this, and some password and payment screens do too."
                    .to_string(),
            ),
        };
    }
    let data = value.get("data");
    let title = data
        .and_then(|d| d.get("title"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let details = data
        .and_then(|d| d.get("details"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    NotifyPayload {
        ts: entry.ts,
        event_type,
        risk: entry.risk.unwrap_or(0.0),
        title,
        details,
    }
}

/// Persisted per-queue exponential backoff (see `Daemon::new`'s comment on
/// why this now survives a restart, unlike the pre-rewrite in-memory version).
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct RetryBackoff {
    pub next_attempt_at_ms: i64,
    pub current_backoff_ms: i64, // 0 until first failure; treated as INITIAL_BACKOFF_MS on first use
}

impl RetryBackoff {
    pub(crate) fn ready(&self, now_ms: i64) -> bool {
        now_ms >= self.next_attempt_at_ms
    }

    pub(crate) fn record_failure(&mut self, now_ms: i64) {
        let backoff = if self.current_backoff_ms == 0 {
            INITIAL_BACKOFF_MS
        } else {
            self.current_backoff_ms
        };
        // Cheap jitter (not security-sensitive) so many devices hitting the same
        // outage don't all retry in lockstep once it clears.
        let jitter_ms = now_ms % 250;
        self.next_attempt_at_ms = now_ms + backoff + jitter_ms;
        self.current_backoff_ms = (backoff * 2).min(MAX_BACKOFF_MS);
    }

    pub(crate) fn record_success(&mut self) {
        self.next_attempt_at_ms = 0;
        self.current_backoff_ms = 0;
    }

    /// Makes the next attempt happen immediately, without resetting the
    /// growing `current_backoff_ms` — used by an explicit flush request
    /// (`Daemon::flush_batch_now`, or the shutdown flush) to bypass the
    /// cooldown for one attempt.
    fn make_ready_now(&mut self, now_ms: i64) {
        self.next_attempt_at_ms = now_ms;
    }
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct UploadState {
    /// Encoded events waiting for the next batch, oldest first (CORE-005).
    pub pending_batch_events: Vec<PendingBatchEvent>,
    /// Only read from a state file written before 0.1.11, which queued events
    /// here until the hash server had them. `migrate_legacy_queue` moves them
    /// into `pending_batch_events`, so this is empty afterwards (CORE-005).
    #[serde(rename = "pending_hash_events")]
    legacy_pending_events: Vec<LogEntry>,
    pub last_batch_at_ms: Option<i64>,
    pub post_login_proof_batches_remaining: u32,
    pub settings: Option<DeviceSettings>,
    pub device_credentials: Option<DeviceCredentials>,
    pub batch_backoff: RetryBackoff,
    /// Set when a heartbeat or extra-high-risk event is enqueued (or an
    /// explicit flush is requested); makes the next batch plan bypass the
    /// interval-wait check. Cleared once the queue empties.
    pub force_flush: bool,
    /// Set specifically by a heartbeat enqueue (or an explicit flush);
    /// additionally bypasses the screen-lock battery gate. Cleared once the
    /// queue empties.
    pub bypass_lock: bool,
}

impl UploadState {
    /// The queued events decoded again, for tests that check what was enqueued.
    #[cfg(any(test, feature = "testing"))]
    pub fn pending_entries(&self) -> Vec<LogEntry> {
        self.pending_batch_events
            .iter()
            .map(|event| rmp_serde::from_slice(&event.encoded).expect("a queued event decodes"))
            .collect()
    }

    /// Moves the events a state file from before 0.1.11 had not yet encoded to
    /// the end of the encoded queue, which already holds the older ones. An
    /// event that cannot be encoded is dropped, as it would be at enqueue.
    /// Called once, right after the state is loaded.
    pub fn migrate_legacy_queue(&mut self) {
        for entry in std::mem::take(&mut self.legacy_pending_events) {
            if let Some(event) = encode_pending(&entry) {
                self.pending_batch_events.push(event);
            }
        }
    }
}

/// Encodes `entry` for the batch queue, or logs and returns `None` when it
/// cannot be encoded (nothing else would ever make it encodable).
fn encode_pending(entry: &LogEntry) -> Option<PendingBatchEvent> {
    let encoded = match encode_batch_event(entry) {
        Ok(bytes) => bytes,
        Err(err) => {
            log_error("encoding an event failed, dropping it", Some(&err));
            return None;
        }
    };
    let notify = entry
        .risk
        .is_some_and(crate::module::lifecycle::is_extra_high_risk)
        .then(|| build_notify_payload(entry));
    Some(PendingBatchEvent {
        ts: entry.ts,
        risk: entry.risk.unwrap_or(0.0),
        encoded,
        is_screenshot: matches!(entry.event, UploadKind::Screenshot { .. }),
        notify,
    })
}

/// Enqueues `kind` for the next batch upload. Called by every other module
/// instead of publishing an `Upload` event. A no-op while unauthenticated.
pub fn enqueue(state: &mut UploadState, now_ms: i64, risk: f32, kind: UploadKind) {
    if state.device_credentials.is_none() {
        return;
    }
    let is_heartbeat = matches!(kind, UploadKind::Heartbeat);
    let is_high_risk = crate::module::lifecycle::is_extra_high_risk(risk);
    let entry = LogEntry {
        ts: now_ms,
        risk: Some(risk),
        event: kind,
    };
    let Some(event) = encode_pending(&entry) else {
        return;
    };
    state.pending_batch_events.push(event);
    if is_heartbeat {
        state.force_flush = true;
        state.bypass_lock = true;
    } else if is_high_risk {
        state.force_flush = true;
    }
}

/// Bypasses the batch backoff cooldown and forces the next tick to flush
/// immediately, regardless of screen-lock state. Used by `Daemon::flush_batch_now`
/// and the daemon's shutdown-time flush.
pub fn request_immediate_flush(state: &mut UploadState, now_ms: i64) {
    state.force_flush = true;
    state.bypass_lock = true;
    state.batch_backoff.make_ready_now(now_ms);
}

fn can_capture(settings: &DeviceSettings) -> bool {
    !settings.wrapping_keys.is_empty()
}

fn batch_recipients(settings: &DeviceSettings) -> Result<Vec<BatchRecipient>, CoreError> {
    if settings.wrapping_keys.is_empty() {
        return Err(CoreError::InvalidState("no batch recipients available"));
    }
    Ok(settings.wrapping_keys.clone())
}

/// The screen-lock battery gate: uploads wait while the screen is locked
/// unless a heartbeat or explicit flush set `bypass_lock`.
fn uploads_unlocked(state: &UploadState, screen_active: bool) -> bool {
    screen_active || state.bypass_lock
}

/// When the pending batch's interval wait ends, or `i64::MIN` when it's
/// ready to send regardless of the interval.
fn batch_due_at_ms(state: &UploadState, batch_interval_ms: i64) -> i64 {
    let urgent = state.post_login_proof_batches_remaining > 0
        || state.force_flush
        || state.pending_batch_events.len() >= MAX_BATCH_ITEMS_PER_UPLOAD;
    match state.last_batch_at_ms {
        Some(last) if !urgent => last + batch_interval_ms,
        _ => i64::MIN,
    }
}

/// The earliest time the pending batch can next upload, or `None` when
/// nothing is pending or it's held by something no timer clears (CORE-020).
pub fn next_batch_attempt_at_ms(
    state: &UploadState,
    batch_interval_ms: i64,
    screen_active: bool,
) -> Option<i64> {
    if state.pending_batch_events.is_empty()
        || !uploads_unlocked(state, screen_active)
        || state.device_credentials.is_none()
        || !state.settings.as_ref().is_some_and(can_capture)
    {
        return None;
    }
    Some(batch_due_at_ms(state, batch_interval_ms).max(state.batch_backoff.next_attempt_at_ms))
}

// ── Batch upload: plan / execute / commit ──────────────────────────────────

pub struct BatchPlan {
    device_id: String,
    refresh_token: String,
    /// The session's chosen server, `None` for the default (CORE-028).
    api_base_url: Option<String>,
    /// An `Err` here (e.g. a recipient key that won't parse) is reported as
    /// a deferred upload so it backs off like any other failure, rather than
    /// leaving the batch due and spinning the loop (CORE-020).
    batch: CoreResult<BatchUpload>,
    count: usize,
}

/// Phase 4: decide whether a batch upload should run this tick.
pub fn plan_batch(
    state: &UploadState,
    now_ms: i64,
    batch_interval_ms: i64,
    screen_active: bool,
) -> Option<BatchPlan> {
    if state.pending_batch_events.is_empty() {
        return None;
    }
    if !uploads_unlocked(state, screen_active) {
        return None;
    }
    let should = batch_due_at_ms(state, batch_interval_ms) <= now_ms;
    if !should || !state.batch_backoff.ready(now_ms) {
        return None;
    }
    let creds = state.device_credentials.as_ref()?;
    let settings = state.settings.as_ref().filter(|s| can_capture(s))?;
    let recipients = batch_recipients(settings).ok()?;

    // CORE-005: the oldest events, in queue order, up to the batch cap
    // (BATCH-002). Any left over go in the next batch.
    let items: Vec<PendingBatchEvent> = state
        .pending_batch_events
        .iter()
        .take(MAX_BATCH_ITEMS_PER_UPLOAD)
        .cloned()
        .collect();
    let count = items.len();
    let start_time_ms = items.iter().map(|event| event.ts).min()?;
    let high_risk_count = items
        .iter()
        .filter(|e| risk_percent(e.risk) >= HIGH_RISK_PERCENT)
        .count() as u32;
    let medium_risk_count = items
        .iter()
        .filter(|e| {
            let percent = risk_percent(e.risk);
            (MEDIUM_RISK_PERCENT..HIGH_RISK_PERCENT).contains(&percent)
        })
        .count() as u32;
    let screenshot_count = items.iter().filter(|e| e.is_screenshot).count() as u32;
    let notifications: Vec<NotifyPayload> = items.iter().filter_map(|e| e.notify.clone()).collect();
    let encoded: Vec<Vec<u8>> = items.into_iter().map(|event| event.encoded).collect();

    let batch = BatchBuilder::build_upload(
        &encoded,
        &CryptoEngine,
        &recipients,
        start_time_ms,
        now_ms,
        high_risk_count,
        medium_risk_count,
        screenshot_count,
        notifications,
    );

    Some(BatchPlan {
        device_id: creds.device_id.clone(),
        refresh_token: creds.refresh_token.clone(),
        api_base_url: creds.api_base_url().map(String::from),
        batch,
        count,
    })
}

#[allow(clippy::large_enum_variant)] // Built once per upload; boxing buys nothing.
pub enum BatchOutcome {
    Uploaded {
        device_id: String,
        count: usize,
        response: UploadedBatchResponse,
    },
    LoggedOut {
        device_id: String,
        error: String,
    },
    Deferred {
        device_id: String,
        error: String,
        /// Fresh settings fetched because the batch could not be built, in
        /// case a stored recipient key is what is wrong with it (CORE-005).
        refreshed: Option<DeviceSettings>,
    },
}

impl BatchOutcome {
    /// The `(context, message)` pair to record in the status page's
    /// recent-errors ring (CORE-018), if this outcome was a failure.
    pub fn error(&self) -> Option<(String, String)> {
        match self {
            BatchOutcome::Uploaded { .. } => None,
            BatchOutcome::LoggedOut { error, .. } | BatchOutcome::Deferred { error, .. } => {
                Some(("batch_upload".to_string(), error.clone()))
            }
        }
    }
}

/// Phase 5b: the actual network call, run without holding the state lock.
pub fn execute_batch<A: ApiTransport>(plan: BatchPlan, api: &A) -> BatchOutcome {
    let batch = match plan.batch {
        Ok(batch) => batch,
        Err(err) => {
            log_warning("building the batch failed, deferring upload", Some(&err));
            let refreshed = api
                .get_device_settings(plan.api_base_url.as_deref(), &plan.refresh_token)
                .ok()
                .map(|device| device.settings);
            return BatchOutcome::Deferred {
                device_id: plan.device_id,
                error: format!("building the batch failed: {err}"),
                refreshed,
            };
        }
    };
    match api.upload_batch(plan.api_base_url.as_deref(), &plan.refresh_token, &batch) {
        Ok(response) => {
            tracing::info!(count = plan.count, "batch upload ok");
            BATCH_UPLOAD_SUCCESS_COUNT.fetch_add(1, Ordering::Relaxed);
            BatchOutcome::Uploaded {
                device_id: plan.device_id,
                count: plan.count,
                response,
            }
        }
        Err(err) if err.ends_session() => {
            log_warning(
                "batch upload: device deregistered or unauth, logging out",
                Some(&err),
            );
            BatchOutcome::LoggedOut {
                device_id: plan.device_id,
                error: format!("device deregistered or unauthorized, logging out: {err}"),
            }
        }
        Err(err) => {
            log_warning("batch upload deferred", Some(&err));
            BatchOutcome::Deferred {
                device_id: plan.device_id,
                error: format!("batch upload deferred: {err}"),
                refreshed: None,
            }
        }
    }
}

/// Phase 5c: apply the batch outcome. Returns `true` if the outcome
/// indicates the device should be logged out (deregistered or unauthorized)
/// — the caller (`Daemon`) performs the actual logout.
pub fn commit_batch(state: &mut UploadState, outcome: BatchOutcome, now_ms: i64) -> bool {
    let device_id = match &outcome {
        BatchOutcome::Uploaded { device_id, .. } => device_id,
        BatchOutcome::LoggedOut { device_id, .. } => device_id,
        BatchOutcome::Deferred { device_id, .. } => device_id,
    };
    if state
        .device_credentials
        .as_ref()
        .is_none_or(|c| &c.device_id != device_id)
    {
        return false;
    }

    match outcome {
        BatchOutcome::Uploaded {
            count, response, ..
        } => {
            state.pending_batch_events.drain(..count);
            if state.post_login_proof_batches_remaining > 0 {
                state.post_login_proof_batches_remaining -= 1;
            }
            state.last_batch_at_ms = Some(now_ms);
            state.settings = Some(response.settings);
            state.batch_backoff.record_success();
            if state.pending_batch_events.is_empty() {
                state.force_flush = false;
                state.bypass_lock = false;
            }
            false
        }
        BatchOutcome::LoggedOut { .. } => true,
        BatchOutcome::Deferred { refreshed, .. } => {
            if let Some(settings) = refreshed {
                state.settings = Some(settings);
            }
            state.batch_backoff.record_failure(now_ms);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockApiClient;

    fn valid_credentials() -> DeviceCredentials {
        DeviceCredentials {
            device_id: "test-device".into(),
            refresh_token: "test-refresh".into(),
            server: None,
        }
    }

    fn valid_settings() -> DeviceSettings {
        DeviceSettings {
            device_id: "test-device".into(),
            name: "test device".into(),
            platform: "test".into(),
            wrapping_keys: vec![BatchRecipient {
                user_id: "test-user".into(),
                pub_key_base64: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
                xwing_pub_key_base64: None,
            }],
            feature_flags: Vec::new(),
            announcement: None,
            dns_filter_domain: None,
        }
    }

    #[allow(clippy::field_reassign_with_default)]
    fn authenticated_state() -> UploadState {
        let mut state = UploadState::default();
        state.device_credentials = Some(valid_credentials());
        state.settings = Some(valid_settings());
        // Isolate tests from the post-login proof-batch mechanic, which would
        // otherwise force a batch upload regardless of interval/lock state.
        state.post_login_proof_batches_remaining = 0;
        state.last_batch_at_ms = Some(0);
        state
    }

    // CORE-005: events are not queued without device credentials.
    #[test]
    fn enqueue_without_credentials_is_a_noop() {
        let mut state = UploadState::default();
        enqueue(&mut state, 1_000, 0.0, UploadKind::CaptureFailed);
        assert!(state.pending_batch_events.is_empty());
    }

    // CORE-005: a heartbeat forces an upload and bypasses the screen-locked hold.
    #[test]
    fn enqueue_heartbeat_forces_flush_and_bypasses_lock() {
        let mut state = authenticated_state();
        enqueue(&mut state, 1_000, 0.0, UploadKind::Heartbeat);
        assert_eq!(state.pending_batch_events.len(), 1);
        assert!(state.force_flush);
        assert!(state.bypass_lock);
    }

    // CORE-005: a high-risk event forces an upload but not past the screen-locked hold.
    #[test]
    fn enqueue_high_risk_forces_flush_but_not_lock_bypass() {
        let mut state = authenticated_state();
        enqueue(
            &mut state,
            1_000,
            crate::module::lifecycle::EXTRA_HIGH_RISK,
            UploadKind::Alert {
                message: "test".into(),
            },
        );
        assert!(state.force_flush);
        assert!(!state.bypass_lock);
    }

    // CORE-005: an enqueued event is encoded right away and waits in the batch queue.
    #[test]
    fn enqueued_event_is_encoded_into_the_batch_queue() {
        let mut state = authenticated_state();
        enqueue(&mut state, 1_000, 0.0, UploadKind::CaptureFailed);
        assert_eq!(state.pending_batch_events.len(), 1);
        assert_eq!(state.pending_batch_events[0].ts, 1_000);
        assert!(!state.pending_batch_events[0].encoded.is_empty());
    }

    // CORE-005: a state file from before 0.1.11 loads, keeps its queued events
    // in order (encoded ones first) and ignores the hash-server fields.
    #[test]
    fn state_from_before_0_2_keeps_its_queued_events_in_order() {
        let old = serde_json::json!({
            "pending_batch_events": [
                {"ts": 1, "risk": 0.0, "encoded": [1], "is_screenshot": false, "notify": null, "seq": 4}
            ],
            "pending_hash_events": [
                {"ts": 2, "risk": 0.1, "type": "capture_failed"}
            ],
            "last_batch_at_ms": 7,
            "next_hash_seq": 5,
            "unconfirmed_through_seq": 4,
            "hash_backoff": {"next_attempt_at_ms": 9, "current_backoff_ms": 2000},
            "batch_backoff": {"next_attempt_at_ms": 0, "current_backoff_ms": 0},
            "hash_token_cache": ["token", 123],
            "force_flush": true,
            "bypass_lock": false
        });
        let mut state: UploadState = serde_json::from_value(old).expect("old state loads");
        state.migrate_legacy_queue();
        let ts: Vec<i64> = state.pending_batch_events.iter().map(|e| e.ts).collect();
        assert_eq!(ts, vec![1, 2]);
        assert_eq!(state.last_batch_at_ms, Some(7));
        assert!(state.force_flush);
    }

    // CORE-005: no batch is uploaded while the screen is locked.
    #[test]
    fn batch_plan_none_when_lock_gate_blocks_and_not_bypassed() {
        let mut state = authenticated_state();
        state.pending_batch_events.push(PendingBatchEvent {
            ts: 0,
            risk: 0.0,
            encoded: vec![1, 2, 3],
            is_screenshot: false,
            notify: None,
        });
        assert!(plan_batch(&state, 1_000, 60_000, false).is_none());
    }

    // CORE-005: an uploaded batch drains the queue.
    #[test]
    fn batch_upload_round_trip_drains_queue_and_advances_state() {
        let mut state = authenticated_state();
        state.pending_batch_events.push(PendingBatchEvent {
            ts: 0,
            risk: 0.0,
            encoded: vec![1, 2, 3],
            is_screenshot: false,
            notify: None,
        });

        let api = MockApiClient::new();
        state.last_batch_at_ms = None;
        let plan = plan_batch(&state, 1_000, 60_000, true).expect("expected a batch plan");
        let outcome = execute_batch(plan, &api);
        let should_logout = commit_batch(&mut state, outcome, 1_000);
        assert!(!should_logout);
        assert!(state.pending_batch_events.is_empty());
    }

    fn pending_batch_event() -> PendingBatchEvent {
        PendingBatchEvent {
            ts: 0,
            risk: 0.0,
            encoded: vec![1, 2, 3],
            is_screenshot: false,
            notify: None,
        }
    }

    /// CORE-005, BATCH-002: a batch holds at most 200 events, oldest first, and
    /// the rest go in the next one.
    #[test]
    fn a_batch_holds_at_most_the_cap_and_the_rest_wait() {
        let mut state = authenticated_state();
        state.last_batch_at_ms = None;
        state
            .pending_batch_events
            .resize(MAX_BATCH_ITEMS_PER_UPLOAD + 5, pending_batch_event());
        let api = MockApiClient::new();

        let plan = plan_batch(&state, 1_000, 60_000, true).expect("a full batch is due");
        let outcome = execute_batch(plan, &api);
        assert!(!commit_batch(&mut state, outcome, 1_000));
        assert_eq!(state.pending_batch_events.len(), 5);
    }

    /// BATCH-002: the payload keeps queue order even when timestamps disagree
    /// with it, and `start_time` is still the earliest event.
    #[test]
    fn batch_keeps_queue_order_when_timestamps_are_out_of_order() {
        use aes_gcm::aead::{Aead, KeyInit};
        use aes_gcm::{Aes256Gcm, Nonce};
        use base64::Engine;
        use hpke::aead::AesGcm256;
        use hpke::kdf::HkdfSha256;
        use hpke::kem::{Kem as KemTrait, X25519HkdfSha256};
        use hpke::{Deserializable, OpModeR, Serializable, setup_receiver};
        use std::io::Read;

        let b64 = base64::engine::general_purpose::STANDARD;
        let (private_key, public_key) = <X25519HkdfSha256 as KemTrait>::gen_keypair();

        let mut state = authenticated_state();
        state.settings.as_mut().unwrap().wrapping_keys[0].pub_key_base64 =
            b64.encode(public_key.to_bytes());
        state.last_batch_at_ms = None;
        for (ts, encoded) in [(300, vec![3]), (100, vec![1]), (200, vec![2])] {
            state.pending_batch_events.push(PendingBatchEvent {
                ts,
                risk: 0.0,
                encoded,
                is_screenshot: false,
                notify: None,
            });
        }

        let plan = plan_batch(&state, 1_000, 60_000, true).expect("expected a batch plan");
        let batch = plan.batch.expect("batch builds");
        assert_eq!(batch.start_time_ms, 100);

        let envelope = b64
            .decode(&batch.access_keys[0].hpke_key_base64)
            .expect("base64");
        let enc = <<X25519HkdfSha256 as KemTrait>::EncappedKey as Deserializable>::from_bytes(
            &envelope[..32],
        )
        .expect("encapped key");
        let batch_key = setup_receiver::<AesGcm256, HkdfSha256, X25519HkdfSha256>(
            &OpModeR::Base,
            &private_key,
            &enc,
            b"",
        )
        .expect("receiver")
        .open(&envelope[32..], b"")
        .expect("open batch key");
        let gzipped = Aes256Gcm::new_from_slice(&batch_key)
            .expect("key")
            .decrypt(Nonce::from_slice(&batch.bytes[..12]), &batch.bytes[12..])
            .expect("decrypt");
        let mut payload = Vec::new();
        flate2::read::GzDecoder::new(gzipped.as_slice())
            .read_to_end(&mut payload)
            .expect("gunzip");
        let events: Vec<Vec<u8>> = rmp_serde::from_slice(&payload).expect("decode");

        assert_eq!(events, vec![vec![3], vec![1], vec![2]]);
    }

    /// Regression test: a batch that can't be built (here, a recipient key
    /// that won't parse) used to make `plan_batch` return `None` with no
    /// backoff, so the batch stayed due and the loop spun (CORE-020).
    #[test]
    fn batch_that_fails_to_build_backs_off_without_calling_the_api() {
        let mut state = authenticated_state();
        state.pending_batch_events.push(PendingBatchEvent {
            ts: 0,
            risk: 0.0,
            encoded: vec![1, 2, 3],
            is_screenshot: false,
            notify: None,
        });
        state.settings.as_mut().unwrap().wrapping_keys[0].pub_key_base64 = "not base64!".into();
        state.last_batch_at_ms = None;

        let api = MockApiClient::new();
        let plan = plan_batch(&state, 1_000, 60_000, true).expect("expected a batch plan");
        let outcome = execute_batch(plan, &api);
        assert!(matches!(outcome, BatchOutcome::Deferred { .. }));
        assert!(!commit_batch(&mut state, outcome, 1_000));

        assert!(api.state().batch_uploads.is_empty());
        assert_eq!(state.pending_batch_events.len(), 1);
        let next = next_batch_attempt_at_ms(&state, 60_000, true).expect("batch still pending");
        assert!(
            next > 1_000,
            "next attempt {next} should wait out a backoff"
        );
    }

    // CORE-005: event_counts use the rounded risk percentage.
    /// The medium/high counts use the rounded percentage, like the web app's
    /// "N% concern (Level)" label, so a digest never disagrees with the log feed.
    #[test]
    fn batch_counts_use_the_rounded_percentage_like_the_web_app() {
        let mut state = authenticated_state();
        state.last_batch_at_ms = None;
        // 39% (low), 40% (medium), 69% (medium), 70% (high), 90% (alert, counted as high).
        for risk in [0.3949_f32, 0.3951, 0.6949, 0.6951, 0.9] {
            state.pending_batch_events.push(PendingBatchEvent {
                risk,
                ..pending_batch_event()
            });
        }

        let plan = plan_batch(&state, 1_000, 60_000, true).expect("expected a batch plan");
        let batch = plan.batch.expect("batch builds");
        assert_eq!(batch.medium_risk_count, 2);
        assert_eq!(batch.high_risk_count, 2);
    }

    // CORE-009: an upload result that arrives after logout is discarded.
    #[test]
    fn commit_ignores_outcome_from_a_stale_session() {
        let mut state = authenticated_state();
        state.pending_batch_events.push(PendingBatchEvent {
            ts: 0,
            risk: 0.0,
            encoded: vec![1, 2, 3],
            is_screenshot: false,
            notify: None,
        });
        let api = MockApiClient::new();
        state.last_batch_at_ms = None;
        let plan = plan_batch(&state, 1_000, 60_000, true).expect("expected a batch plan");

        // Logout races the in-flight (unlocked) network call.
        state = UploadState::default();

        let outcome = execute_batch(plan, &api);
        let should_logout = commit_batch(&mut state, outcome, 1_000);
        assert!(!should_logout);
        assert!(
            state.pending_batch_events.is_empty(),
            "logout already cleared the queue; the stale outcome must not resurrect it"
        );
    }
}
