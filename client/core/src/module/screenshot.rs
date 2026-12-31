pub mod fingerprint;
pub mod image_pipeline;
pub mod image_regions;
pub mod risk_classifier;

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};
use crate::model::{DeviceSettings, ScreenshotSkipReason, StatusSkipReason, UploadKind};
use crate::module::capture_availability::{self, CaptureAvailabilityState};
use crate::module::lifecycle::{EXTRA_HIGH_RISK, is_extra_high_risk};
use crate::module::upload::{self, UploadState};
use crate::platform::ScreenshotHooks;
use crate::rng::RandomSource;
use risk_classifier::{RiskClassifier, Screen};
use virtue_text_detection::{OcrError, OcrResult, ScreenshotOCR};

/// What finds the text to black out: the platform's OCR engine, or a stand-in in tests.
pub trait TextReader {
    fn detect(&self, image: &[u8]) -> Result<OcrResult, OcrError>;
}

impl TextReader for ScreenshotOCR {
    fn detect(&self, image: &[u8]) -> Result<OcrResult, OcrError> {
        ScreenshotOCR::detect(self, image)
    }
}

#[cfg(not(test))]
const MODEL_BYTES: &[u8] = include_bytes!("../../models/nsfw_small_v1.nnef.tar");

/// Lenient deserializer for the dedup fingerprint: any value that doesn't match the current
/// [`fingerprint::Fingerprint`] shape — e.g. a fingerprint written by an older build whose
/// format has since changed — decodes to `None` instead of failing the whole state load.
fn deserialize_fingerprint_lenient<'de, D>(
    deserializer: D,
) -> Result<Option<fingerprint::Fingerprint>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or(None))
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct ScreenshotState {
    /// Randomly-drawn (exponential inter-arrival) time of the next screenshot
    /// attempt. `None` means "take one immediately" — the state right after
    /// login, before the first draw.
    pub next_screenshot_at_ms: Option<i64>,
    /// Until when captures are drawn [`FREQUENT_INTERVAL_MS`] apart on
    /// average, because a screenshot got a high rating (CORE-037).
    pub frequent_until_ms: Option<i64>,
    pub enabled: bool,
    /// Grayscale grid fingerprint of the last frame we actually uploaded (size scales
    /// with the screen resolution; see [`fingerprint`]). Used to dedup: a capture whose
    /// fingerprint hasn't materially changed from this one is suppressed. Always compared
    /// against the last *uploaded* frame (never the previous capture) so cumulative
    /// sub-threshold drift eventually crosses the threshold and forces a fresh upload.
    #[serde(default, deserialize_with = "deserialize_fingerprint_lenient")]
    pub last_uploaded_fingerprint: Option<fingerprint::Fingerprint>,
    /// CORE-018 status data: when a capture was last attempted (whether it
    /// uploaded, was skipped, or failed), when one last actually produced an
    /// upload, and why the most recent attempt didn't. `last_skip_reason` is
    /// cleared by every successful capture so it can't outlive its cause.
    #[serde(default)]
    pub last_attempt_at_ms: Option<i64>,
    #[serde(default)]
    pub last_capture_at_ms: Option<i64>,
    #[serde(default)]
    pub last_skip_reason: Option<StatusSkipReason>,
    /// When a web browser last blocked a capture of the current stretch. While
    /// this is set, further ones don't alert again (CORE-038).
    #[serde(default)]
    pub last_protected_at_ms: Option<i64>,
}

/// A capture has to succeed at least this long after the last protected one
/// to end the stretch, so a dialog or the notification shade over a protected
/// screen doesn't bring a second alert (CORE-038).
const PROTECTED_STRETCH_GAP_MS: i64 = 10 * 60 * 1000;

impl ScreenshotState {
    /// Ends the protected stretch if a capture succeeding at `now_ms` may. A
    /// clock behind the last protected capture always ends it, so a clock
    /// change can't silence alerts for good. See CORE-038.
    fn note_success_after_protected(&mut self, now_ms: i64) {
        self.last_protected_at_ms = self
            .last_protected_at_ms
            .filter(|&at| (at..at + PROTECTED_STRETCH_GAP_MS).contains(&now_ms));
    }
}

/// How long captures stay frequent after a high rating, and how far apart they
/// are then on average (CORE-037).
const FREQUENT_WINDOW_MS: i64 = 10 * 60_000;
const FREQUENT_INTERVAL_MS: i64 = 60_000;

/// Draws and stores the next capture time: about `normal_interval_ms` away, or
/// sooner while captures are frequent after a high rating (CORE-037).
fn schedule_next(
    state: &mut ScreenshotState,
    now_ms: i64,
    normal_interval_ms: i64,
    rng: &dyn RandomSource,
) {
    let frequent = state.frequent_until_ms.is_some_and(|until| now_ms < until);
    let mean_ms = if frequent {
        normal_interval_ms.min(FREQUENT_INTERVAL_MS)
    } else {
        normal_interval_ms
    };
    state.next_screenshot_at_ms = Some(draw_next_screenshot_at_ms(now_ms, mean_ms, rng));
}

/// Draws the next screenshot time via an exponential inter-arrival: every
/// second has the same chance of being chosen, averaging `mean_ms` apart. See
/// CORE-003.
fn draw_next_screenshot_at_ms(now_ms: i64, mean_ms: i64, rng: &dyn RandomSource) -> i64 {
    let u = rng.uniform();
    let delay_ms = -(mean_ms as f64) * (1.0 - u).ln();
    now_ms + delay_ms.round() as i64
}

/// Enable screenshot capture on login: the first screenshot is taken
/// immediately, on the next tick.
pub fn enable(state: &mut ScreenshotState) {
    state.enabled = true;
    state.next_screenshot_at_ms = None;
}

/// Disable screenshot capture on logout.
pub fn disable(state: &mut ScreenshotState) {
    state.enabled = false;
    state.next_screenshot_at_ms = None;
}

/// What `plan` decided to do this tick — passed to `capture_and_process`.
pub struct CapturePlan {
    anchor: Option<fingerprint::Fingerprint>,
}

/// Feature flag (API-061) that turns on per-image risk scoring (CORE-004).
pub const PER_IMAGE_NSFW_FLAG: &str = "per_image_nsfw";

/// How `capture_and_process` scores a screenshot's risk (CORE-004).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scoring {
    /// [`RiskClassifier::classify_image`]: one look at the whole frame.
    WholeFrame,
    /// [`RiskClassifier::classify_regions`]: each photo-like region on its own.
    PerImage(Screen),
}

impl Scoring {
    /// Per-image scoring when the device's owner has [`PER_IMAGE_NSFW_FLAG`], treating Android
    /// and iOS screenshots as phone screens. Otherwise whole-frame scoring, including before
    /// settings are first fetched.
    pub fn for_device(settings: Option<&DeviceSettings>, platform_name: &str) -> Self {
        if !settings.is_some_and(|s| s.has_feature_flag(PER_IMAGE_NSFW_FLAG)) {
            return Self::WholeFrame;
        }
        Self::PerImage(match platform_name {
            "android" | "ios" => Screen::Phone,
            _ => Screen::Desktop,
        })
    }
}

/// Phase 2a (cheap): decide whether a screenshot is due this tick, applying
/// the locked/screensaver gate. Draws and stores the next scheduled time
/// whenever a decision (capture or skip) is made, so pacing continues either
/// way.
pub fn plan(
    state: &mut ScreenshotState,
    upload: &mut UploadState,
    hooks: &dyn ScreenshotHooks,
    now_ms: i64,
    mean_interval_ms: i64,
    rng: &dyn RandomSource,
) -> CoreResult<Option<CapturePlan>> {
    if !state.enabled {
        return Ok(None);
    }

    let due = state
        .next_screenshot_at_ms
        .is_none_or(|next| now_ms >= next);
    if !due {
        return Ok(None);
    }

    // Gate 1 — locked / screensaver: checked before capturing (cheap). Fail-safe
    // to `false` (fall back to the diff gate), never silently suppress.
    if hooks.is_locked_or_screensaver()? {
        schedule_next(state, now_ms, mean_interval_ms, rng);
        state.last_attempt_at_ms = Some(now_ms);
        state.last_skip_reason = Some(StatusSkipReason::LockedOrScreensaver);
        upload::enqueue(
            upload,
            now_ms,
            0.0,
            UploadKind::ScreenshotSkipped {
                reason: ScreenshotSkipReason::LockedOrScreensaver,
            },
        );
        return Ok(None);
    }

    schedule_next(state, now_ms, mean_interval_ms, rng);
    Ok(Some(CapturePlan {
        anchor: state.last_uploaded_fingerprint.clone(),
    }))
}

/// Builds a forced-capture plan, bypassing the interval-due gate (Gate 0)
/// but keeping the locked/screensaver gate (Gate 1). Used for an
/// on-demand "capture now" request rather than the normal cadence. Unlike
/// `plan`, this never touches `state.next_screenshot_at_ms` — the schedule
/// for the next *automatic* capture is left undisturbed, unless `commit` finds
/// that the forced frame got a high rating (CORE-037) — and never
/// enqueues a `ScreenshotSkipped` upload when locked, since there's no
/// scheduled slot being consumed. `anchor` is always `None`, so the
/// fingerprint-diff gate in `capture_and_process` always treats the forced
/// frame as changed (same as the very first capture ever).
pub fn plan_forced(
    state: &ScreenshotState,
    hooks: &dyn ScreenshotHooks,
) -> CoreResult<Option<CapturePlan>> {
    if !state.enabled {
        return Ok(None);
    }

    if hooks.is_locked_or_screensaver()? {
        return Ok(None);
    }

    Ok(Some(CapturePlan { anchor: None }))
}

/// Outcome of the heavy capture pipeline.
pub enum CaptureOutcome {
    Failed {
        /// Why the capture failed, kept for the status page's recent-errors
        /// ring (CORE-018) rather than only reaching the log.
        reason: String,
    },
    StaticFrame,
    /// The platform had nothing to capture (CORE-003): not a failure, and
    /// nothing is uploaded.
    NothingToCapture,
    /// An app blocked the screenshot (CORE-038): partners are told, and
    /// nothing is uploaded.
    ProtectedScreen {
        browser: bool,
    },
    Uploaded {
        risk: f32,
        kind: UploadKind,
        fingerprint: Option<fingerprint::Fingerprint>,
    },
}

/// Phase 2b (slow): capture -> fingerprint diff -> classify -> redact ->
/// image process. Unit-testable on its own.
///
/// A panic anywhere in the pipeline (a framework that fails to load, say) is caught and
/// reported as a failed capture, so it is counted towards Capture Failed (CORE-003).
pub fn capture_and_process(
    plan: CapturePlan,
    hooks: &dyn ScreenshotHooks,
    classifier: Option<&RiskClassifier>,
    scoring: Scoring,
    ocr: Option<&dyn TextReader>,
) -> CaptureOutcome {
    let run = std::panic::AssertUnwindSafe(|| {
        capture_and_process_inner(plan, hooks, classifier, scoring, ocr)
    });
    match std::panic::catch_unwind(run) {
        Ok(outcome) => outcome,
        Err(payload) => {
            let msg = payload
                .downcast_ref::<String>()
                .map(String::as_str)
                .or_else(|| payload.downcast_ref::<&str>().copied())
                .unwrap_or("unknown panic");
            tracing::error!(panic = msg, "capture panicked");
            CaptureOutcome::Failed {
                reason: format!("capture panicked: {msg}"),
            }
        }
    }
}

fn capture_and_process_inner(
    plan: CapturePlan,
    hooks: &dyn ScreenshotHooks,
    classifier: Option<&RiskClassifier>,
    scoring: Scoring,
    ocr: Option<&dyn TextReader>,
) -> CaptureOutcome {
    let screenshot = match hooks.take_screenshot() {
        Ok(s) => s,
        Err(CoreError::NothingToCapture) => return CaptureOutcome::NothingToCapture,
        Err(CoreError::ProtectedScreen { browser }) => {
            return CaptureOutcome::ProtectedScreen { browser };
        }
        Err(err) => {
            return CaptureOutcome::Failed {
                reason: format!("take_screenshot failed: {err}"),
            };
        }
    };

    // Decoded once and shared by the fingerprint, the classifier, redaction, and the image
    // pipeline below — all of them only need derivatives of the same decoded frame, so
    // decoding it repeatedly would be a wasted full-resolution allocation each time. A decode
    // failure here is unrecoverable (every step downstream needs a decoded image), so it fails
    // the whole capture immediately rather than limping through steps that would all fail on
    // the same bytes anyway.
    let decoded = match image::load_from_memory(&screenshot.bytes) {
        Ok(img) => img,
        Err(err) => {
            tracing::error!(error = %err, "screenshot decode failed");
            return CaptureOutcome::Failed {
                reason: format!("screenshot decode failed: {err}"),
            };
        }
    };

    // Gate 2 — screen-change diff vs the last *uploaded* frame. With no prior uploaded
    // fingerprint we always upload the first frame.
    let fp = fingerprint::fingerprint_from_image(&decoded);
    let static_frame = match plan.anchor.as_ref() {
        Some(prev) => !fingerprint::changed(prev, &fp),
        None => false,
    };
    if static_frame {
        return CaptureOutcome::StaticFrame;
    }

    // Classify before the (consuming) image pipeline. A `None` classifier (model
    // failed to load) or a classify error fails safe to risk 0 with no raw scores,
    // logged so an always-0 misconfiguration is diagnosable.
    // Per-image scoring also reports its model runs and each image it found (BATCH-003).
    let scores = classifier.and_then(|c| {
        let scores = match scoring {
            Scoring::WholeFrame => c.classify_image(&decoded).map(|s| (s, None)),
            Scoring::PerImage(screen) => c.classify_regions(&decoded, screen).map(|r| {
                let images = r.regions.iter().map(|r| r.to_scored_image()).collect();
                (r.scores, Some((r.model_runs, images)))
            }),
        };
        match scores {
            Ok(scores) => Some(scores),
            Err(err) => {
                tracing::warn!(error = %err, "classify failed, recording risk 0");
                None
            }
        }
    });
    let (risk, skin_detection, nsfw_detection, details) = match scores {
        Some((scores, details)) => (scores.risk, Some(scores.skin), scores.nsfw, details),
        None => (0.0, None, None, None),
    };
    let (model_runs, images) = details.unzip();

    let redacted = redact_text(ocr, &screenshot.bytes, decoded);
    let processed =
        match image_pipeline::ImagePipeline.process_image(redacted, screenshot.captured_at_ms) {
            Ok(p) => p,
            Err(err) => {
                tracing::error!(error = %err, "screenshot image pipeline failed");
                return CaptureOutcome::Failed {
                    reason: format!("screenshot image pipeline failed: {err}"),
                };
            }
        };

    CaptureOutcome::Uploaded {
        risk,
        kind: UploadKind::Screenshot {
            image: processed.bytes,
            content_type: processed.content_type,
            skin_detection,
            nsfw_detection,
            model_runs,
            images,
        },
        fingerprint: Some(fp),
    }
}

/// Phase 2c: apply the capture outcome. A high rating makes the next captures
/// more frequent, replacing the time `plan` drew (CORE-037).
pub fn commit(
    state: &mut ScreenshotState,
    upload: &mut UploadState,
    availability: &mut CaptureAvailabilityState,
    outcome: Option<CaptureOutcome>,
    now_ms: i64,
    mean_interval_ms: i64,
    rng: &dyn RandomSource,
) {
    if outcome.is_some() {
        state.last_attempt_at_ms = Some(now_ms);
    }

    match outcome {
        None => {}
        Some(CaptureOutcome::Failed { .. }) => {
            state.last_skip_reason = Some(StatusSkipReason::CaptureFailed);
            capture_availability::note_failure(availability, now_ms);
        }
        Some(CaptureOutcome::NothingToCapture) => {}
        Some(CaptureOutcome::ProtectedScreen { browser }) => {
            state.last_skip_reason = Some(StatusSkipReason::ProtectedScreen);
            let risk = if !browser || state.last_protected_at_ms.is_some() {
                0.0
            } else {
                EXTRA_HIGH_RISK
            };
            // Only a browser's stretch counts, or a banking app would use up
            // the alert for the private browsing after it.
            if browser {
                state.last_protected_at_ms = Some(now_ms);
            }
            upload::enqueue(upload, now_ms, risk, UploadKind::ProtectedScreen);
        }
        Some(CaptureOutcome::StaticFrame) => {
            state.note_success_after_protected(now_ms);
            state.last_skip_reason = Some(StatusSkipReason::StaticScreen);
            capture_availability::note_success(availability);
            upload::enqueue(
                upload,
                now_ms,
                0.0,
                UploadKind::ScreenshotSkipped {
                    reason: ScreenshotSkipReason::StaticScreen,
                },
            );
        }
        Some(CaptureOutcome::Uploaded {
            risk,
            kind,
            fingerprint,
        }) => {
            state.note_success_after_protected(now_ms);
            state.last_capture_at_ms = Some(now_ms);
            state.last_skip_reason = None;
            capture_availability::note_success(availability);
            upload::enqueue(upload, now_ms, risk, kind);
            if is_extra_high_risk(risk) {
                state.frequent_until_ms = Some(now_ms + FREQUENT_WINDOW_MS);
                schedule_next(state, now_ms, mean_interval_ms, rng);
            }
            if let Some(fp) = fingerprint {
                state.last_uploaded_fingerprint = Some(fp);
            }
        }
    }
}

/// Detects and blacks out on-screen text, operating on the already-decoded frame (`img`) so
/// this doesn't need its own PNG decode — `engine.detect` still needs the original encoded
/// `bytes` since Vision/Tesseract/etc. decode the frame themselves internally. When the text
/// can't be read, the whole frame is blurred instead (CORE-004).
fn redact_text(
    ocr: Option<&dyn TextReader>,
    bytes: &[u8],
    img: image::DynamicImage,
) -> image::DynamicImage {
    let Some(engine) = ocr else {
        tracing::warn!("no OCR engine, blurring the whole screenshot");
        return blur_whole(img);
    };
    match engine.detect(bytes) {
        Ok(result) if !result.regions.is_empty() => redact_text_regions(img, &result.regions),
        Ok(_) => img,
        Err(err) => {
            tracing::warn!(error = %err, "OCR failed, blurring the whole screenshot");
            blur_whole(img)
        }
    }
}

/// How many pixels of detail [`blur_whole`] leaves along the shorter side. The shorter side,
/// so that monitors side by side each keep what one alone would.
const UNREAD_SHORT_SIDE: u32 = 12;

/// Shrinks the frame to [`UNREAD_SHORT_SIDE`] and scales it back up. Nothing finer than that
/// survives, whatever is done to the picture afterwards.
fn blur_whole(img: image::DynamicImage) -> image::DynamicImage {
    use image::imageops::FilterType::Triangle;

    let (width, height) = (img.width(), img.height());
    let short = width.min(height).max(1);
    let shrink = |dim: u32| (dim * UNREAD_SHORT_SIDE).div_ceil(short).max(1);
    let tiny = img.resize_exact(shrink(width), shrink(height), Triangle);
    // Freed before the full-size copy is made, which matters on iOS.
    drop(img);
    tiny.resize_exact(width, height, Triangle)
}

/// Blacks out each detected text region. Public so `examples/redaction_demo.rs` can run the
/// same step on its own.
pub fn redact_text_regions(
    img: image::DynamicImage,
    regions: &[virtue_text_detection::TextRegion],
) -> image::DynamicImage {
    let mut img = img.to_rgba8();
    for r in regions {
        let bb = &r.bounding_box;
        for py in (bb.y as u32)..((bb.y + bb.height) as u32).min(img.height()) {
            for px in (bb.x as u32)..((bb.x + bb.width) as u32).min(img.width()) {
                img.put_pixel(px, py, image::Rgba([0, 0, 0, 255]));
            }
        }
    }
    image::DynamicImage::ImageRgba8(img)
}

/// Builds the (lazily-initializing) NSFW classifier. Construction itself is infallible — the
/// model isn't actually parsed/built until the first classification that needs it; see
/// [`RiskClassifier::new`].
pub fn load_classifier() -> Option<RiskClassifier> {
    #[cfg(not(test))]
    {
        Some(RiskClassifier::new(MODEL_BYTES))
    }
    #[cfg(test)]
    {
        None
    }
}

/// Loads the OCR engine used to redact text before upload. `None` (with a
/// logged warning) if unavailable on this platform, so that every screenshot
/// is blurred whole (CORE-004).
pub fn load_ocr() -> Option<ScreenshotOCR> {
    #[cfg(not(test))]
    {
        match ScreenshotOCR::new(Default::default()) {
            Ok(ocr) => Some(ocr),
            Err(err) => {
                tracing::warn!(error = %err, "OCR unavailable, screenshots will be blurred whole");
                None
            }
        }
    }
    #[cfg(test)]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BatchRecipient, DeviceCredentials, DeviceSettings, Screenshot};
    use crate::testing::{TestPlatformHooks, TestRandomSource};

    #[allow(clippy::field_reassign_with_default)]
    fn authenticated_upload() -> UploadState {
        let mut upload = UploadState::default();
        upload.device_credentials = Some(DeviceCredentials {
            device_id: "d".into(),
            refresh_token: "r".into(),
            server: None,
        });
        upload.settings = Some(DeviceSettings {
            device_id: "d".into(),
            name: "n".into(),
            platform: "p".into(),
            wrapping_keys: vec![BatchRecipient {
                user_id: "u".into(),
                pub_key_base64: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
                xwing_pub_key_base64: None,
            }],
            feature_flags: Vec::new(),
            announcement: None,
            dns_filter_domain: None,
        });
        upload
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn disabled_never_plans_a_capture() {
        let mut state = ScreenshotState::default();
        let mut upload = authenticated_upload();
        let hooks = TestPlatformHooks::new();
        let rng = TestRandomSource::new();
        let plan = plan(&mut state, &mut upload, &hooks, 1_000, 300_000, &rng).unwrap();
        assert!(plan.is_none());
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn enabled_with_no_prior_schedule_captures_immediately() {
        let mut state = ScreenshotState::default();
        enable(&mut state);
        let mut upload = authenticated_upload();
        let hooks = TestPlatformHooks::new();
        let rng = TestRandomSource::new();
        let plan = plan(&mut state, &mut upload, &hooks, 1_000, 300_000, &rng).unwrap();
        assert!(plan.is_some());
        assert!(state.next_screenshot_at_ms.is_some());
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn not_due_before_the_drawn_time() {
        let mut state = ScreenshotState::default();
        enable(&mut state);
        state.next_screenshot_at_ms = Some(60_000);
        let mut upload = authenticated_upload();
        let hooks = TestPlatformHooks::new();
        let rng = TestRandomSource::new();
        let plan = plan(&mut state, &mut upload, &hooks, 30_000, 300_000, &rng).unwrap();
        assert!(plan.is_none());
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn locked_screen_skips_capture_and_reschedules() {
        let mut state = ScreenshotState::default();
        enable(&mut state);
        let mut upload = authenticated_upload();
        let hooks = TestPlatformHooks::new();
        hooks.set_locked_or_screensaver(true);
        let rng = TestRandomSource::new();
        let plan = plan(&mut state, &mut upload, &hooks, 1_000, 300_000, &rng).unwrap();
        assert!(plan.is_none());
        assert!(state.next_screenshot_at_ms.is_some());
        assert!(upload.pending_entries().into_iter().any(|e| matches!(
            e.event,
            UploadKind::ScreenshotSkipped {
                reason: ScreenshotSkipReason::LockedOrScreensaver
            }
        )));
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn static_frame_is_suppressed_but_capture_failure_is_reported() {
        use crate::testing::fixtures::solid_png_screenshot;
        let hooks = TestPlatformHooks::new();
        hooks.set_default_screenshot(solid_png_screenshot(100));
        let anchor = fingerprint::fingerprint(&solid_png_screenshot(100).bytes).unwrap();
        let outcome = capture_and_process(
            CapturePlan {
                anchor: Some(anchor),
            },
            &hooks,
            None,
            Scoring::WholeFrame,
            None,
        );
        assert!(matches!(outcome, CaptureOutcome::StaticFrame));
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn changed_frame_uploads() {
        use crate::testing::fixtures::solid_png_screenshot;
        let hooks = TestPlatformHooks::new();
        hooks.set_default_screenshot(solid_png_screenshot(220));
        let anchor = fingerprint::fingerprint(&solid_png_screenshot(10).bytes).unwrap();
        let outcome = capture_and_process(
            CapturePlan {
                anchor: Some(anchor),
            },
            &hooks,
            None,
            Scoring::WholeFrame,
            None,
        );
        assert!(matches!(outcome, CaptureOutcome::Uploaded { .. }));
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn capture_failure_reported() {
        let hooks = TestPlatformHooks::new();
        hooks.queue_screenshot(Err(crate::error::CoreError::CommandFailed("boom".into())));
        let outcome = capture_and_process(
            CapturePlan { anchor: None },
            &hooks,
            None,
            Scoring::WholeFrame,
            None,
        );
        assert!(matches!(outcome, CaptureOutcome::Failed { .. }));
    }

    // CORE-003: a platform with nothing to capture is not a failure.
    #[test]
    fn nothing_to_capture_is_a_quiet_skip() {
        let hooks = TestPlatformHooks::new();
        hooks.queue_screenshot(Err(crate::error::CoreError::NothingToCapture));
        let outcome = capture_and_process(
            CapturePlan { anchor: None },
            &hooks,
            None,
            Scoring::WholeFrame,
            None,
        );
        assert!(matches!(outcome, CaptureOutcome::NothingToCapture));

        let mut state = ScreenshotState::default();
        let mut upload = authenticated_upload();
        let mut availability = CaptureAvailabilityState::default();
        for _ in 0..5 {
            commit(
                &mut state,
                &mut upload,
                &mut availability,
                Some(CaptureOutcome::NothingToCapture),
                1_000,
                300_000,
                &TestRandomSource::new(),
            );
        }
        capture_availability::tick(&mut availability, &mut upload, 1_000);
        assert!(!availability.failing);
        assert!(state.last_skip_reason.is_none());
        assert!(state.last_capture_at_ms.is_none());
        assert!(upload.pending_batch_events.is_empty());
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn capture_panic_is_a_capture_failure() {
        struct Panics;
        impl ScreenshotHooks for Panics {
            fn take_screenshot(&self) -> crate::error::CoreResult<crate::Screenshot> {
                panic!("class VNImageRequestHandler could not be found");
            }
        }
        let outcome = capture_and_process(
            CapturePlan { anchor: None },
            &Panics,
            None,
            Scoring::WholeFrame,
            None,
        );
        assert!(matches!(outcome, CaptureOutcome::Failed { .. }));
    }

    // CORE-004: per-image scoring behind its feature flag.
    #[test]
    fn per_image_scoring_needs_its_feature_flag() {
        let mut upload = authenticated_upload();
        assert_eq!(Scoring::for_device(None, "linux"), Scoring::WholeFrame);
        assert_eq!(
            Scoring::for_device(upload.settings.as_ref(), "linux"),
            Scoring::WholeFrame
        );

        let settings = upload.settings.as_mut().unwrap();
        settings.feature_flags = vec![PER_IMAGE_NSFW_FLAG.into()];
        assert_eq!(
            Scoring::for_device(upload.settings.as_ref(), "windows"),
            Scoring::PerImage(Screen::Desktop)
        );
        assert_eq!(
            Scoring::for_device(upload.settings.as_ref(), "android"),
            Scoring::PerImage(Screen::Phone)
        );
        assert_eq!(
            Scoring::for_device(upload.settings.as_ref(), "ios"),
            Scoring::PerImage(Screen::Phone)
        );
    }

    // CORE-021: force_capture_now.
    #[test]
    fn plan_forced_bypasses_the_interval_due_gate() {
        let mut state = ScreenshotState::default();
        enable(&mut state);
        state.next_screenshot_at_ms = Some(1_000_000_000);
        let hooks = TestPlatformHooks::new();
        let plan = plan_forced(&state, &hooks).unwrap();
        assert!(plan.is_some());
        assert_eq!(
            state.next_screenshot_at_ms,
            Some(1_000_000_000),
            "plan_forced must not disturb the normal capture schedule"
        );
    }

    // CORE-021: force_capture_now.
    #[test]
    fn plan_forced_still_respects_locked_or_screensaver() {
        let mut state = ScreenshotState::default();
        enable(&mut state);
        let hooks = TestPlatformHooks::new();
        hooks.set_locked_or_screensaver(true);
        let plan = plan_forced(&state, &hooks).unwrap();
        assert!(plan.is_none());
    }

    // CORE-021: force_capture_now.
    #[test]
    fn plan_forced_is_a_noop_when_disabled() {
        let state = ScreenshotState::default();
        let hooks = TestPlatformHooks::new();
        let plan = plan_forced(&state, &hooks).unwrap();
        assert!(plan.is_none());
    }

    // CORE-003: screenshot scheduling and gates.
    #[test]
    fn draw_next_screenshot_is_deterministic_given_a_fixed_uniform() {
        let rng = TestRandomSource::new();
        rng.queue(0.5);
        let next = draw_next_screenshot_at_ms(0, 300_000, &rng);
        let expected = (-(300_000f64) * (0.5f64).ln()).round() as i64;
        assert_eq!(next, expected);
        assert!(next > 0);
    }

    fn fail_until_threshold(
        state: &mut ScreenshotState,
        upload: &mut UploadState,
        availability: &mut CaptureAvailabilityState,
    ) {
        for _ in 0..5 {
            commit(
                state,
                upload,
                availability,
                Some(CaptureOutcome::Failed {
                    reason: "boom".into(),
                }),
                1_000,
                300_000,
                &TestRandomSource::new(),
            );
        }
        capture_availability::tick(availability, upload, 1_000);
    }

    // CORE-006: capture_failing is set at the Capture Failed threshold and
    // stays set until a capture succeeds; an unchanged screen is a success.
    #[test]
    fn capture_failing_lasts_until_a_capture_succeeds() {
        let mut state = ScreenshotState::default();
        let mut upload = authenticated_upload();
        let mut availability = CaptureAvailabilityState::default();

        commit(
            &mut state,
            &mut upload,
            &mut availability,
            Some(CaptureOutcome::Failed {
                reason: "boom".into(),
            }),
            1_000,
            300_000,
            &TestRandomSource::new(),
        );
        capture_availability::tick(&mut availability, &mut upload, 1_000);
        assert!(!availability.failing, "one failure is below the threshold");

        fail_until_threshold(&mut state, &mut upload, &mut availability);
        assert!(availability.failing);

        // No capture attempted (a locked screen, say) changes nothing.
        commit(
            &mut state,
            &mut upload,
            &mut availability,
            None,
            2_000,
            300_000,
            &TestRandomSource::new(),
        );
        capture_availability::tick(&mut availability, &mut upload, 2_000);
        assert!(availability.failing, "the alert reset must not clear it");

        commit(
            &mut state,
            &mut upload,
            &mut availability,
            Some(CaptureOutcome::StaticFrame),
            3_000,
            300_000,
            &TestRandomSource::new(),
        );
        assert!(!availability.failing, "an unchanged screen is a success");
    }

    /// Stands in for the platform's OCR engine: the regions it "finds" as `(x, y, w, h)`, or a
    /// failure.
    struct StandInReader(Option<Vec<(f32, f32, f32, f32)>>);

    impl TextReader for StandInReader {
        fn detect(&self, _image: &[u8]) -> Result<OcrResult, OcrError> {
            let Some(found) = &self.0 else {
                return Err(OcrError::Recognition("stand-in failure".into()));
            };
            let regions = found
                .iter()
                .map(|&(x, y, width, height)| virtue_text_detection::TextRegion {
                    text: "word".into(),
                    bounding_box: virtue_text_detection::BoundingBox {
                        x,
                        y,
                        width,
                        height,
                    },
                })
                .collect();
            Ok(OcrResult {
                regions,
                text: String::new(),
            })
        }
    }

    /// A screen whose top half has stripes as thick as the strokes of a large heading, above a
    /// red and a blue block with a little skin tone in one.
    fn striped_screenshot() -> Screenshot {
        let img = image::RgbImage::from_fn(1920, 1080, |x, y| {
            image::Rgb(match (x, y) {
                (_, 0..540) if (x / 24) % 2 == 0 => [0, 0, 0],
                (_, 0..540) => [255, 255, 255],
                (100..400, 700..900) => [210, 150, 120],
                (0..960, _) => [200, 30, 30],
                _ => [30, 30, 200],
            })
        });
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Png,
            )
            .unwrap();
        Screenshot {
            captured_at_ms: 1_000,
            bytes,
            content_type: "image/png".into(),
        }
    }

    /// Runs one capture of [`striped_screenshot`].
    fn capture_striped(
        ocr: Option<&dyn TextReader>,
        anchor: Option<fingerprint::Fingerprint>,
    ) -> CaptureOutcome {
        let hooks = TestPlatformHooks::new();
        hooks.set_default_screenshot(striped_screenshot());
        // The little skin tone stays under the gate, so the empty model is never loaded.
        let classifier = RiskClassifier::new(&[]);
        capture_and_process(
            CapturePlan { anchor },
            &hooks,
            Some(&classifier),
            Scoring::WholeFrame,
            ocr,
        )
    }

    /// The uploaded picture, its risk and skin score, and its fingerprint.
    fn uploaded(outcome: CaptureOutcome) -> (Vec<u8>, f32, Option<f32>, fingerprint::Fingerprint) {
        let CaptureOutcome::Uploaded {
            risk,
            kind:
                UploadKind::Screenshot {
                    image,
                    skin_detection,
                    ..
                },
            fingerprint,
        } = outcome
        else {
            panic!("expected an uploaded screenshot");
        };
        (image, risk, skin_detection, fingerprint.unwrap())
    }

    /// The difference between the lightest and darkest pixel along a row of the 240x135
    /// picture, from column `from` to `to`.
    fn contrast(webp: &[u8], row: u32, from: u32, to: u32) -> u32 {
        let img = webp::Decoder::new(webp).decode().unwrap().to_image();
        assert_eq!((img.width(), img.height()), (240, 135));
        let img = img.to_luma8();
        let values: Vec<u8> = (from..to).map(|x| img.get_pixel(x, row).0[0]).collect();
        u32::from(values.iter().max().unwrap() - values.iter().min().unwrap())
    }

    // CORE-004: when the text can't be read, the whole picture is blurred and uploaded as usual,
    // with the score of the original.
    #[test]
    fn unread_text_blurs_the_whole_screenshot() {
        let (normal, risk, skin, fp) = uploaded(capture_striped(
            Some(&StandInReader(Some(Vec::new()))),
            None,
        ));
        assert!(risk > 0.0);
        assert!(contrast(&normal, 33, 20, 220) > 100);

        let failing = StandInReader(None);
        for ocr in [None, Some(&failing as &dyn TextReader)] {
            let (image, unread_risk, unread_skin, unread_fp) = uploaded(capture_striped(ocr, None));
            assert!(contrast(&image, 33, 20, 220) < 40);
            assert_eq!((unread_risk, unread_skin), (risk, skin));

            // The colors of large areas remain.
            let img = webp::Decoder::new(&image).decode().unwrap().to_image();
            let img = img.to_rgb8();
            let (left, right) = (img.get_pixel(80, 125).0, img.get_pixel(200, 100).0);
            assert!(left[0] > 150 && left[2] < 90, "{left:?}");
            assert!(right[2] > 150 && right[0] < 90, "{right:?}");

            // An unchanged screen is still recognized as one.
            assert!(!fingerprint::changed(&fp, &unread_fp));
            assert!(matches!(
                capture_striped(ocr, Some(unread_fp)),
                CaptureOutcome::StaticFrame
            ));
        }
    }

    // CORE-004: the text the engine finds is blacked out, and only that.
    #[test]
    fn found_text_is_blacked_out() {
        let reader = StandInReader(Some(vec![(0.0, 0.0, 960.0, 540.0)]));
        let (image, ..) = uploaded(capture_striped(Some(&reader), None));
        let img = webp::Decoder::new(&image).decode().unwrap().to_image();
        assert!(img.to_luma8().get_pixel(60, 33).0[0] < 20);
        assert!(contrast(&image, 33, 10, 110) < 20);
        assert!(contrast(&image, 33, 130, 230) > 100);
    }

    // CORE-004: an engine that works and finds no text leaves the picture alone.
    #[test]
    fn no_text_found_leaves_the_picture_alone() {
        let reader = StandInReader(Some(Vec::new()));
        let (image, ..) = uploaded(capture_striped(Some(&reader), None));
        let expected = image_pipeline::ImagePipeline
            .process(striped_screenshot())
            .unwrap();
        assert_eq!(image, expected.bytes);
    }
}
