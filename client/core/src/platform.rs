use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{CoreError, CoreResult};
use crate::model::Screenshot;

/// Object-safe subset of platform capabilities. Used as a trait object
/// (`Box<dyn ScreenshotHooks>`) in modules.
pub trait ScreenshotHooks: Send + Sync + 'static {
    fn take_screenshot(&self) -> CoreResult<Screenshot>;

    fn get_time_utc_ms(&self) -> CoreResult<i64> {
        let duration = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| CoreError::CommandFailed(e.to_string()))?;
        i64::try_from(duration.as_millis())
            .map_err(|_| CoreError::InvalidState("system clock overflow"))
    }

    /// True if the session is locked or a screensaver is active.
    ///
    /// While locked/screensaving the user cannot be viewing real content, so the
    /// screenshot module suppresses capture unconditionally. `Ok(false)` is the
    /// fail-safe default when the state can't be determined (unknown session) —
    /// i.e. fall back to the diff gate, never silently suppress. The default
    /// implementation returns `Ok(false)` for platforms without the concept
    /// (e.g. mobile); desktop platforms override it.
    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        Ok(false)
    }
}

/// Live, per-tick I/O feeding the lifecycle late-wakeup model. See
/// `daemon::lifecycle` for how these hooks are used.
pub trait LifecycleHooks: Send + Sync + 'static {
    /// Same semantics/default as `ScreenshotHooks::get_time_utc_ms`.
    fn get_utc_clock_ms(&self) -> CoreResult<i64> {
        let duration = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| CoreError::CommandFailed(e.to_string()))?;
        i64::try_from(duration.as_millis())
            .map_err(|_| CoreError::InvalidState("system clock overflow"))
    }

    /// A clock that does not advance while the system is suspended — used
    /// only by `lifecycle::tick`'s suspend evidence (CORE-002), never in
    /// place of `get_utc_clock_ms` itself. Default falls back to
    /// `get_utc_clock_ms`: on a platform with no distinct suspend-safe
    /// primitive, suspend evidence simply never triggers, which is safe (it
    /// can only ever *add* an excuse, never remove one).
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        self.get_utc_clock_ms()
    }

    /// A clock that counts from boot, including time spent suspended, and
    /// that setting the system clock does not move. The daemon's own clock
    /// is carried forward on it between server responses (CORE-027). Default
    /// falls back to `get_utc_clock_ms`: on a platform without one, the
    /// daemon's clock follows the system clock until the next response
    /// corrects it.
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        self.get_utc_clock_ms()
    }

    /// Start of the current expected-running window (OS session/user login),
    /// as a UTC timestamp. `None` if not yet knowable.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>>;

    /// End of the most recently closed expected-running window (OS
    /// session/user logout), as a UTC timestamp. `None` while the current
    /// session is presumed still open.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>>;

    /// Whether the late-wakeup tamper model (CORE-002)
    /// applies on this platform at all — skips `lifecycle::tick` entirely
    /// when `false`. Only iOS returns `false`: its Safari extension host can
    /// be suspended the instant the device locks with no notification and no
    /// boot/shutdown/session API at all, so every stall looks identical and
    /// there's no meaningful "late wakeup" signal to build there.
    fn lifecycle_enabled(&self) -> bool {
        true
    }
}

/// Marker trait for platform implementations. Kept as a supertrait rather
/// than requiring call sites to name both `ScreenshotHooks` and
/// `LifecycleHooks` individually.
pub trait PlatformHooks: ScreenshotHooks + LifecycleHooks {}

impl<T: ScreenshotHooks + LifecycleHooks> PlatformHooks for T {}

/// What only the platform knows about itself, for Report an Issue
/// (CORE-030). Separate from `PlatformHooks` because the daemon loop never
/// needs it, and because a caller whose daemon is down answers the request
/// itself (`request::SavedState`) with no `PlatformHooks` at hand.
pub trait ReportHooks: Send + Sync {
    /// The OS and device, e.g. "Linux 6.8.0; Ubuntu 24.04.1 LTS". Never empty.
    fn platform_details(&self) -> String;

    /// The recent logs to attach, as stored. The core redacts and trims them.
    fn recent_logs(&self) -> Option<Vec<u8>>;
}

/// For a platform that has not supplied its own: it reports `unknown` and
/// attaches no logs.
pub struct NoReportHooks;

impl ReportHooks for NoReportHooks {
    fn platform_details(&self) -> String {
        "unknown".to_string()
    }

    fn recent_logs(&self) -> Option<Vec<u8>> {
        None
    }
}
