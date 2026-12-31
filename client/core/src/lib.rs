pub mod api;
pub mod build_info;
mod clock;
pub mod config;
pub mod crypto;
pub mod daemon;
pub mod error;
pub mod force_capture;
/// Empty on platforms whose CLI/tray is in-process; see the module's own
/// `#![cfg]`.
pub mod ipc;
pub mod logging;
pub mod model;
pub mod module;
pub mod platform;
pub mod request;
pub mod rng;
pub mod state;
/// The text users see, written from `text/strings/en.json` (docs/text.md).
pub mod text {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/generated/text.rs"
    ));
}

#[cfg(any(test, feature = "testing"))]
pub mod testing;

pub use build_info::{BUILD_LABEL, build_label};
pub use config::{
    Config, DEFAULT_API_BASE_URL, default_batch_window_seconds, default_capture_interval_seconds,
};
pub use daemon::{DAEMON_STATE_VERSION, Daemon, DaemonState};
pub use error::{CoreError, CoreResult, ErrorCode};
pub use force_capture::{ForcedCaptureOutcome, wait_for_upload as wait_for_forced_capture_upload};
pub use model::{
    AnnouncementLevel, DeviceAnnouncement, DeviceCredentials, DeviceSettings, Redacted,
    ScreenshotSkipReason, StatusError, StatusHeadline, StatusSkipReason, UploadKind,
};
pub use model::{
    AuthState, BatchUpload, ChosenServer, EventData, LogEntry, LoopOutcome, Screenshot,
    ServiceStatus,
};
pub use module::dns_filter::{DnsProbe, SystemDnsProbe};
pub use module::upload::Upload;
pub use platform::{LifecycleHooks, NoReportHooks, PlatformHooks, ReportHooks, ScreenshotHooks};
pub use request::{ErrorReply, Reply, Request, SavedState};
pub use rng::{OsRandomSource, RandomSource};
pub use state::{load_state, read_state, store_state};
