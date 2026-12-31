use std::collections::BTreeMap;

use crate::text;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

// ── Payload types (shared by event system and upload pipeline) ────────────────

/// Wraps a value so that its `Debug` output is always `[REDACTED]`.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Redacted<T>(pub T);

impl<T> std::fmt::Debug for Redacted<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[REDACTED]")
    }
}

impl<T: std::ops::Deref<Target = str>> std::ops::Deref for Redacted<T> {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl From<String> for Redacted<String> {
    fn from(s: String) -> Self {
        Redacted(s)
    }
}

impl From<&str> for Redacted<String> {
    fn from(s: &str) -> Self {
        Redacted(s.to_string())
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "snake_case")]
pub enum ScreenshotSkipReason {
    StaticScreen,        // duplicate frame (fingerprint unchanged)
    LockedOrScreensaver, // session locked / screensaver / screen off
}

/// Why the most recent screenshot attempt didn't produce an upload. Kept
/// deliberately separate from [`ScreenshotSkipReason`], which is a wire
/// format the API and web app decode: this one is local status only (CORE-018)
/// and can gain variants — such as an outright capture failure, which is not a
/// "skip" — without touching the uploaded event shape.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum StatusSkipReason {
    StaticScreen,
    LockedOrScreensaver,
    CaptureFailed,
    ProtectedScreen,
}

impl StatusSkipReason {
    /// The words every client shows for this reason (CORE-018, CLIENT-007).
    pub fn message(&self) -> &'static str {
        match self {
            Self::StaticScreen => text::CORE_SKIP_STATIC_SCREEN,
            Self::LockedOrScreensaver => text::CORE_SKIP_LOCKED,
            Self::CaptureFailed => text::CORE_SKIP_CAPTURE_FAILED,
            Self::ProtectedScreen => text::CORE_SKIP_PROTECTED,
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum UploadKind {
    Screenshot {
        /// A msgpack `bin` value in the batch (BATCH-004).
        #[serde(with = "serde_bytes")]
        image: Vec<u8>,
        content_type: String,
        /// Raw skin-tone heuristic score ∈ [0.0, 1.0] from the risk classifier (dev metadata).
        /// `None` on older logs or when no classifier was available.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        skin_detection: Option<f32>,
        /// Raw NSFW model probability ∈ [0.0, 1.0] from the risk classifier (dev metadata).
        /// `None` when the skin gate skipped the model, on older logs, or when no classifier
        /// was available.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        nsfw_detection: Option<f32>,
        /// How many times the NSFW model ran. Only set by per-image scoring (CORE-004).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_runs: Option<u32>,
        /// Every image per-image scoring found on the screen, largest first; empty when it
        /// found none. `None` under whole-frame scoring.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<ScoredImage>>,
    },
    /// The user explicitly quit the monitor while it was expected to be
    /// running. Always high risk.
    UserStop,
    /// Monitoring resumed after a prior `UserStop`. Always risk 0% — purely
    /// informational, pairing with the `UserStop` it follows.
    UserStart,
    ScreenshotSkipped {
        reason: ScreenshotSkipReason,
    },
    Alert {
        message: String,
    },
    CaptureFailed,
    /// An app blocked screenshots, so nothing could be captured. Risk 90% for
    /// the first of a web browser's stretch, which emails partners, and 0% for
    /// the rest and for any other app. See CORE-038.
    ProtectedScreen,
    Dev {
        title: String,
        details: Option<String>,
    },
    Heartbeat,
    /// A single wakeup was more than two minutes late, or the sum of recent
    /// lateness (over the last 10 tracked wakeups) exceeded 5 minutes.
    /// Excused near a system login/logout. See CORE-002.
    ScreenshotMissed,
    /// The daemon detected that the last known system login time changed.
    /// Always risk 0%. See CORE-006.
    SystemLogin {
        utc_ms: i64,
    },
    /// The daemon detected that the last known system logout time changed.
    /// Always risk 0%. See CORE-006.
    SystemLogout {
        utc_ms: i64,
    },
    /// The daemon process started more than `RESTART_ALERT_THRESHOLD` times
    /// within a rolling window — evidence of a crash loop or repeated kill.
    /// See CORE-018.
    RepeatedRestarts {
        count: u32,
        window_ms: i64,
    },
    /// The check domain resolved normally: the owner's DNS filter is not in
    /// use on this device. Risk 90%, so partners are emailed at once. See CORE-029.
    DnsFilterInactive {
        domain: String,
    },
    /// The check domain is blocked again after a `DnsFilterInactive`.
    /// Risk 0%. See CORE-029.
    DnsFilterActive {
        domain: String,
    },
    /// The settings stopped naming a check domain; `domain` is the one that
    /// was checked. Risk 90%. See CORE-029.
    DnsFilterCheckRemoved {
        domain: String,
    },
}

/// One image found on a screenshot and how it scored (BATCH-003).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScoredImage {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    /// Skin-tone score ∈ [0.0, 1.0].
    pub skin: f32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gray: bool,
    /// The model's NSFW score ∈ [0.0, 1.0]; `None` when the skin gate skipped the image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nsfw: Option<f32>,
    /// The NSFW score of the mirrored image, when the confirmation pass ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mirrored: Option<f32>,
    /// The image's final score, which the risk is built from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f32>,
}

/// Hand-written so the captured screenshot bytes never reach a log line
/// verbatim — every other field prints exactly as `#[derive(Debug)]` would.
impl std::fmt::Debug for UploadKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UploadKind::Screenshot {
                image,
                content_type,
                skin_detection,
                nsfw_detection,
                model_runs,
                images,
            } => write!(
                f,
                "Screenshot {{ image: <{} bytes>, content_type: {content_type:?}, skin_detection: {skin_detection:?}, nsfw_detection: {nsfw_detection:?}, model_runs: {model_runs:?}, images: {images:?} }}",
                image.len()
            ),
            UploadKind::UserStop => write!(f, "UserStop"),
            UploadKind::UserStart => write!(f, "UserStart"),
            UploadKind::ScreenshotSkipped { reason } => {
                write!(f, "ScreenshotSkipped {{ reason: {reason:?} }}")
            }
            UploadKind::Alert { message } => write!(f, "Alert {{ message: {message:?} }}"),
            UploadKind::CaptureFailed => write!(f, "CaptureFailed"),
            UploadKind::ProtectedScreen => write!(f, "ProtectedScreen"),
            UploadKind::Dev { title, details } => {
                write!(f, "Dev {{ title: {title:?}, details: {details:?} }}")
            }
            UploadKind::Heartbeat => write!(f, "Heartbeat"),
            UploadKind::ScreenshotMissed => write!(f, "ScreenshotMissed"),
            UploadKind::SystemLogin { utc_ms } => {
                write!(f, "SystemLogin {{ utc_ms: {utc_ms:?} }}")
            }
            UploadKind::SystemLogout { utc_ms } => {
                write!(f, "SystemLogout {{ utc_ms: {utc_ms:?} }}")
            }
            UploadKind::RepeatedRestarts { count, window_ms } => {
                write!(
                    f,
                    "RepeatedRestarts {{ count: {count:?}, window_ms: {window_ms:?} }}"
                )
            }
            UploadKind::DnsFilterInactive { domain } => {
                write!(f, "DnsFilterInactive {{ domain: {domain:?} }}")
            }
            UploadKind::DnsFilterActive { domain } => {
                write!(f, "DnsFilterActive {{ domain: {domain:?} }}")
            }
            UploadKind::DnsFilterCheckRemoved { domain } => {
                write!(f, "DnsFilterCheckRemoved {{ domain: {domain:?} }}")
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Screenshot {
    pub captured_at_ms: i64,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
    pub content_type: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(transparent)]
pub struct EventData(pub BTreeMap<String, Value>);

impl EventData {
    pub fn insert(&mut self, key: impl Into<String>, value: Value) {
        self.0.insert(key.into(), value);
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    pub fn object(&self) -> Map<String, Value> {
        self.0.clone().into_iter().collect()
    }

    pub fn from_pairs(pairs: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut data = Self::default();
        for (key, value) in pairs {
            data.insert(key, Value::String(value));
        }
        data
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub ts: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk: Option<f32>,
    #[serde(flatten)]
    pub event: UploadKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchUpload {
    pub start_time_ms: i64,
    pub end_time_ms: i64,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
    pub access_keys: Vec<BatchAccessKey>,
    /// Total number of events in this batch.
    pub total_count: u32,
    /// Number of events in this batch whose risk fell in the high band (>= 0.7).
    pub high_risk_count: u32,
    /// Number of events in this batch whose risk fell in the medium band (0.4–0.7).
    pub medium_risk_count: u32,
    /// Number of `UploadKind::Screenshot` events in this batch.
    pub screenshot_count: u32,
    /// Alert-email metadata for any high-risk events in this batch, carried
    /// alongside the batch upload instead of a separate notify call.
    #[serde(default)]
    pub notifications: Vec<NotifyPayload>,
}

/// Minimal metadata sent alongside a batch upload to trigger an alert email for a
/// high-risk event. The event body itself is uploaded end-to-end encrypted via the
/// same batch; this payload carries only what the notification email needs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotifyPayload {
    pub ts: i64,
    #[serde(rename = "type")]
    pub event_type: String,
    pub risk: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchAccessKey {
    pub user_id: String,
    pub hpke_key_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceCredentials {
    pub device_id: String,
    pub refresh_token: String,
    /// The server the user chose at login (CORE-028). `None` is the build's
    /// default, which is also what every session from before this field reads as.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<ChosenServer>,
}

impl DeviceCredentials {
    /// The API base URL this session's requests go to, or `None` for the
    /// build's default.
    pub fn api_base_url(&self) -> Option<&str> {
        self.server.as_ref().map(|s| s.api_base_url.as_str())
    }
}

/// A server other than the build's default, as resolved at login (CORE-028).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChosenServer {
    pub api_base_url: String,
    /// The web app the server's emails link to (API-007), when it said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_app_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceSettings {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    /// Every recipient the device must wrap batch keys for: the owner (when they
    /// have a public key) followed by all accepted partners.
    #[serde(default)]
    pub wrapping_keys: Vec<BatchRecipient>,
    /// Keys of the feature flags enabled for the device's owner (API-061). A key
    /// not listed is off, as is every flag before settings are first fetched.
    #[serde(default)]
    pub feature_flags: Vec<String>,
    /// The announcement the server chose for this device (API-068), shown by
    /// every client through `ServiceStatus.announcement` (CLIENT-033).
    #[serde(default)]
    pub announcement: Option<DeviceAnnouncement>,
    /// The domain the owner blocks in their DNS filter, checked by CORE-029.
    /// `None` turns the check off.
    #[serde(default)]
    pub dns_filter_domain: Option<String>,
}

/// A message for the person using this device, such as a request to update by
/// hand (API-068). The core only passes it through for the client to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceAnnouncement {
    pub message: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub level: AnnouncementLevel,
}

/// How prominently a client shows an announcement (CLIENT-033). A level a newer
/// server sends that this build doesn't know reads as `Info`, so it can never
/// make the device settings unreadable.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnnouncementLevel {
    Warning,
    Urgent,
    // Last, because serde only allows `other` on the last variant.
    #[default]
    #[serde(other)]
    Info,
}

impl DeviceSettings {
    pub fn has_feature_flag(&self, key: &str) -> bool {
        self.feature_flags.iter().any(|flag| flag == key)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRecipient {
    pub user_id: String,
    pub pub_key_base64: String,
    /// The recipient's X-Wing public key, when they have one (BATCH-005).
    #[serde(default)]
    pub xwing_pub_key_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HashParams {
    pub version: String,
    pub algorithm: String,
    pub memory_cost_kib: u32,
    pub time_cost: u32,
    pub parallelism: u32,
    pub salt_length: u32,
    pub hkdf_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AuthState {
    pub device_credentials: Option<DeviceCredentials>,
    /// The email the device was registered with, kept so every platform's
    /// status page can name the signed-in account (CORE-010) instead of each
    /// one stashing it separately. `None` on states written before this
    /// existed, and cleared on logout.
    #[serde(default)]
    pub account_email: Option<String>,
    /// The server of the last successful login as the user typed it, `None`
    /// for the default. Logout keeps it (CORE-008, CORE-009).
    #[serde(default)]
    pub remembered_server: Option<String>,
}

/// One entry in the daemon's recent-errors ring (CORE-018). `context` is a
/// short stable identifier for the failing phase (`"batch_upload"`,
/// `"screenshot_capture"`, …) so a UI can group or filter without parsing
/// `message`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StatusError {
    pub at_ms: i64,
    pub context: String,
    pub message: String,
}

/// The core's part of the CLIENT-006 headline (CORE-010): the first of these
/// that matches. Each app maps it to its own words and puts its own setup and
/// "Monitoring stopped" rows around it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum StatusHeadline {
    #[default]
    SignedOut,
    Paused,
    NeedsAttention,
    Active,
    Waiting,
}

/// Everything a platform's status page shows, assembled by
/// `module::status::build`. See CORE-010; every field but `is_running` is
/// derivable from persisted state plus compile-time config, so a client whose
/// daemon isn't running reports the same data from disk.
///
/// New fields are all `#[serde(default)]`: this struct is the IPC wire shape
/// between a client and a possibly-older daemon process (`ipc.rs`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ServiceStatus {
    pub is_authenticated: bool,
    pub is_running: bool,
    /// Whether the user stopped monitoring and hasn't resumed it (CORE-033).
    #[serde(default)]
    pub monitoring_stopped: bool,
    /// When that stop began. `None` while not stopped (CORE-010).
    #[serde(default)]
    pub monitoring_stopped_at_ms: Option<i64>,
    #[serde(default)]
    pub account_email: Option<String>,
    pub device_id: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
    /// Wrapping keys minus the owner's own key. `None` until device settings
    /// have been fetched at least once — distinct from a real count of zero.
    #[serde(default)]
    pub partner_count: Option<usize>,
    #[serde(default)]
    pub pending_batch_count: usize,
    pub pending_request_count: usize,
    pub last_loop_at_ms: Option<i64>,
    #[serde(default)]
    pub last_screenshot_attempt_at_ms: Option<i64>,
    #[serde(default)]
    pub last_screenshot_at_ms: Option<i64>,
    #[serde(default)]
    pub last_skip_reason: Option<StatusSkipReason>,
    /// `last_skip_reason` in words (CORE-018).
    #[serde(default)]
    pub last_skip_message: Option<String>,
    /// Capture failures reached the CORE-006 threshold and no capture has
    /// succeeded since.
    #[serde(default)]
    pub capture_failing: bool,
    #[serde(default)]
    pub last_batch_at_ms: Option<i64>,
    /// Required, unlike the fields around it: the app and core ship together,
    /// and a daemon too old to send it is answered with `unknown_reply`.
    pub headline: StatusHeadline,
    #[serde(default)]
    pub recent_errors: Vec<StatusError>,
    #[serde(default)]
    pub api_base_url: String,
    /// The chosen server's web app, absent for the build's default (CORE-010).
    #[serde(default)]
    pub web_app_url: Option<String>,
    /// The server to offer at the next sign-in (CORE-010).
    #[serde(default)]
    pub remembered_server: Option<String>,
    #[serde(default)]
    pub capture_interval_seconds: u64,
    #[serde(default)]
    pub batch_window_seconds: u64,
    #[serde(default)]
    pub announcement: Option<DeviceAnnouncement>,
    /// The `request::PROTOCOL_VERSION` of the core that answered (CORE-030).
    /// 0 from a daemon older than CORE-030, which sends none.
    #[serde(default)]
    pub protocol_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoopOutcome {
    pub ran_at_ms: i64,
    pub status: ServiceStatus,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // CORE-028: credentials saved before a server could be chosen use the default.
    #[test]
    fn credentials_without_a_server_use_the_default() {
        let creds: DeviceCredentials =
            serde_json::from_value(json!({ "device_id": "d", "refresh_token": "r" })).unwrap();
        assert_eq!(creds.server, None);
        assert_eq!(creds.api_base_url(), None);
        assert_eq!(
            serde_json::to_value(&creds).unwrap(),
            json!({ "device_id": "d", "refresh_token": "r" }),
            "the default server adds nothing to the state file"
        );
    }

    // BATCH-003: event type and data encoding.
    #[test]
    fn upload_kind_user_stop_serializes_to_tagged_shape() {
        let upload = UploadKind::UserStop;
        assert_eq!(
            serde_json::to_value(upload).unwrap(),
            json!({ "type": "user_stop" })
        );
    }

    // BATCH-003: event type and data encoding.
    #[test]
    fn upload_kind_screenshot_missed_serializes_to_tagged_shape() {
        // CORE-002: "The late wakeup event SHOULD be called
        // \"screenshot_missed\"."
        let upload = UploadKind::ScreenshotMissed;
        assert_eq!(
            serde_json::to_value(upload).unwrap(),
            json!({ "type": "screenshot_missed" })
        );
    }

    // BATCH-003: event type and data encoding.
    #[test]
    fn upload_kind_system_login_serializes_to_tagged_shape() {
        let upload = UploadKind::SystemLogin { utc_ms: 1_000 };
        assert_eq!(
            serde_json::to_value(upload).unwrap(),
            json!({
                "type": "system_login",
                "data": { "utc_ms": 1_000 }
            })
        );
    }

    // BATCH-003: event type and data encoding.
    #[test]
    fn upload_kind_system_logout_serializes_to_tagged_shape() {
        let upload = UploadKind::SystemLogout { utc_ms: 2_000 };
        assert_eq!(
            serde_json::to_value(upload).unwrap(),
            json!({
                "type": "system_logout",
                "data": { "utc_ms": 2_000 }
            })
        );
    }

    // BATCH-003, CORE-029: the DNS filter events carry the domain they are about.
    #[test]
    fn dns_filter_events_serialize_to_tagged_shape() {
        let cases = [
            (
                UploadKind::DnsFilterInactive {
                    domain: "blocked.example".into(),
                },
                "dns_filter_inactive",
            ),
            (
                UploadKind::DnsFilterActive {
                    domain: "blocked.example".into(),
                },
                "dns_filter_active",
            ),
            (
                UploadKind::DnsFilterCheckRemoved {
                    domain: "blocked.example".into(),
                },
                "dns_filter_check_removed",
            ),
        ];
        for (upload, kind) in cases {
            assert_eq!(
                serde_json::to_value(upload).unwrap(),
                json!({ "type": kind, "data": { "domain": "blocked.example" } })
            );
        }
    }

    // BATCH-003: event type and data encoding.
    #[test]
    fn screenshot_per_image_details_serialize_only_what_was_measured() {
        // BATCH-003: `gray` only when true, model scores only when the model ran.
        let upload = UploadKind::Screenshot {
            image: vec![1],
            content_type: "image/webp".into(),
            skin_detection: Some(0.5),
            nsfw_detection: Some(0.25),
            model_runs: Some(2),
            images: Some(vec![
                ScoredImage {
                    x: 10,
                    y: 20,
                    width: 300,
                    height: 200,
                    skin: 0.5,
                    gray: false,
                    nsfw: Some(0.75),
                    mirrored: Some(0.5),
                    score: Some(0.0),
                },
                ScoredImage {
                    x: 0,
                    y: 0,
                    width: 64,
                    height: 64,
                    skin: 0.0,
                    gray: true,
                    nsfw: None,
                    mirrored: None,
                    score: None,
                },
            ]),
        };
        let value = serde_json::to_value(upload).unwrap();
        assert_eq!(value["data"]["model_runs"], json!(2));
        assert_eq!(
            value["data"]["images"],
            json!([
                { "x": 10, "y": 20, "width": 300, "height": 200, "skin": 0.5,
                  "nsfw": 0.75, "mirrored": 0.5, "score": 0.0 },
                { "x": 0, "y": 0, "width": 64, "height": 64, "skin": 0.0, "gray": true },
            ])
        );

        let whole_frame = UploadKind::Screenshot {
            image: vec![1],
            content_type: "image/webp".into(),
            skin_detection: None,
            nsfw_detection: None,
            model_runs: None,
            images: None,
        };
        let value = serde_json::to_value(whole_frame).unwrap();
        assert!(value["data"].get("model_runs").is_none());
        assert!(value["data"].get("images").is_none());
    }

    // CORE-016: state persistence.
    #[test]
    fn screenshot_queued_by_an_older_client_still_loads() {
        // A screenshot saved in event_state.json before per-image details existed.
        let upload: UploadKind = serde_json::from_value(json!({
            "type": "screenshot",
            "data": {
                "image": [1, 2],
                "content_type": "image/webp",
                "skin_detection": 0.5,
                "nsfw_detection": 0.25
            }
        }))
        .unwrap();
        let UploadKind::Screenshot {
            skin_detection,
            nsfw_detection,
            model_runs,
            images,
            ..
        } = upload
        else {
            panic!("expected a screenshot");
        };
        assert_eq!((skin_detection, nsfw_detection), (Some(0.5), Some(0.25)));
        assert_eq!((model_runs, images), (None, None));
    }
}

#[cfg(test)]
mod wording_tests {
    use super::StatusSkipReason::*;

    // CORE-018, CLIENT-007: the exact words for each skip reason.
    #[test]
    fn each_skip_reason_has_its_words() {
        assert_eq!(
            StaticScreen.message(),
            "Screen unchanged since the last upload"
        );
        assert_eq!(
            LockedOrScreensaver.message(),
            "Screen locked or screensaver active"
        );
        assert_eq!(CaptureFailed.message(), "Capture failed");
        assert_eq!(ProtectedScreen.message(), "An app blocked screenshots");
    }
}
