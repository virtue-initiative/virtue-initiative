use std::ffi::{CStr, CString};
use std::fs;
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use anyhow::{anyhow, Context, Result};
use once_cell::sync::OnceCell;
use serde::de::DeserializeOwned;
use virtue_core::api::{BugReportRequest, HttpApiClient};
use virtue_core::module::status;
use virtue_core::{
    AuthState, Config, CoreError, CoreResult, Daemon, DaemonState, DeviceSettings, LifecycleHooks,
    Screenshot, ScreenshotHooks, ServiceStatus,
};

static CORE: OnceCell<IosCore> = OnceCell::new();
// Kept alive for the process lifetime; dropping it would silently stop the
// background thread that flushes buffered log lines. A dedicated `OnceCell`
// (rather than piggybacking on `CORE`, which has no room to hold a guard)
// still only ever runs its init closure once per process.
static LOG_GUARD: OnceCell<tracing_appender::non_blocking::WorkerGuard> = OnceCell::new();

const DEFAULT_BASE_API_URL: &str = virtue_core::DEFAULT_API_BASE_URL;

const CAPTURE_STATUS_READY: c_int = 0;
const CAPTURE_STATUS_PERMISSION_MISSING: c_int = 1;
const CAPTURE_STATUS_SESSION_UNAVAILABLE: c_int = 2;
const CAPTURE_STATUS_UNKNOWN: c_int = 3;

unsafe extern "C" {
    fn virtue_ios_capture_status() -> c_int;
    fn virtue_ios_capture_png_write(out_ptr: *mut *const u8, out_len: *mut usize) -> c_int;
    fn virtue_ios_capture_png_release(ptr: *const u8, len: usize);
}

type IosDaemon = Daemon<IosPlatformHooks, HttpApiClient>;

struct IosCore {
    state_dir: PathBuf,
    daemon: Arc<IosDaemon>,
    daemon_running: Mutex<bool>,
    /// The last status built from the state file, with the file's modified
    /// time and length when it was read. See `status_from_state_file`.
    status_cache: Mutex<Option<((SystemTime, u64), ServiceStatus)>>,
}

#[derive(Clone)]
struct IosPlatformHooks;

impl IosPlatformHooks {
    fn capture_status(&self) -> c_int {
        unsafe { virtue_ios_capture_status() }
    }

    fn capture_png(&self) -> Result<Vec<u8>, CoreError> {
        let mut ptr: *const u8 = std::ptr::null();
        let mut len: usize = 0;

        let rc = unsafe { virtue_ios_capture_png_write(&mut ptr, &mut len) };
        if rc != 0 {
            return Err(CoreError::CommandFailed(format!(
                "capture callback returned error code {rc}"
            )));
        }
        if ptr.is_null() || len == 0 {
            return Err(CoreError::CommandFailed(
                "capture callback returned empty frame".to_string(),
            ));
        }

        let bytes = unsafe { std::slice::from_raw_parts(ptr, len).to_vec() };
        unsafe { virtue_ios_capture_png_release(ptr, len) };
        Ok(bytes)
    }
}

impl ScreenshotHooks for IosPlatformHooks {
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        match self.capture_status() {
            CAPTURE_STATUS_READY => {
                let bytes = self.capture_png()?;
                Ok(Screenshot {
                    captured_at_ms: self.get_time_utc_ms()?,
                    bytes,
                    content_type: "image/png".to_string(),
                })
            }
            CAPTURE_STATUS_PERMISSION_MISSING => Err(CoreError::CommandFailed(
                "capture permission missing".to_string(),
            )),
            CAPTURE_STATUS_SESSION_UNAVAILABLE => Err(CoreError::CommandFailed(
                "capture session unavailable".to_string(),
            )),
            CAPTURE_STATUS_UNKNOWN => Err(CoreError::CommandFailed(
                "capture status unknown".to_string(),
            )),
            other => Err(CoreError::CommandFailed(format!(
                "unexpected capture status code: {other}"
            ))),
        }
    }
}

// iOS has no boot/shutdown/session API surface available to a Safari
// extension host, and `lifecycle_enabled()` returning `false` means
// `Daemon::tick_once` never calls `lifecycle::tick` at all — these two
// getters exist only to satisfy the trait and are never read.
impl LifecycleHooks for IosPlatformHooks {
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }

    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }

    fn lifecycle_enabled(&self) -> bool {
        false
    }
}

/// Installs the process-wide `tracing` subscriber on first call, writing
/// daily-rotated plain-text logs to `<data_dir>/logs/virtue.<date>.log`.
/// Subsequent calls are no-ops. No runtime override (no shell env vars on
/// mobile) — the compiled-in default filter for the build type is used
/// directly.
///
/// Uses the same `Builder` with an explicit `.log` filename suffix that
/// Mac/Windows use (the bare `rolling::daily` constructor leaves the
/// filename extensionless, e.g. `virtue.2026-08-22`), so every platform's
/// log files look alike.
fn init_logging(data_dir: &Path) {
    LOG_GUARD.get_or_init(|| {
        let log_dir = data_dir.join("logs");
        if let Err(err) = fs::create_dir_all(&log_dir) {
            eprintln!("failed to create logs dir {}: {err}", log_dir.display());
        }
        if let Err(err) = virtue_core::logging::prune_old_logs(
            &log_dir,
            &virtue_core::logging::DEFAULT_FILE_LOG_POLICY,
        ) {
            eprintln!("failed to prune old logs: {err}");
        }

        let file_appender = tracing_appender::rolling::Builder::new()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix(virtue_core::logging::DEFAULT_FILE_LOG_POLICY.file_name_prefix)
            .filename_suffix("log")
            .build(&log_dir);

        let filter = tracing_subscriber::EnvFilter::new(
            virtue_core::logging::default_filter_directive(cfg!(debug_assertions)),
        );

        let guard = match file_appender {
            Ok(file_appender) => {
                let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
                tracing_subscriber::fmt()
                    .with_env_filter(filter)
                    .with_writer(non_blocking)
                    .with_ansi(false)
                    .init();
                guard
            }
            Err(err) => {
                eprintln!("failed to open log file in {}: {err}", log_dir.display());
                let (non_blocking, guard) = tracing_appender::non_blocking(std::io::stderr());
                tracing_subscriber::fmt()
                    .with_env_filter(filter)
                    .with_writer(non_blocking)
                    .with_ansi(false)
                    .init();
                guard
            }
        };

        // Default Rust panic messages go to stderr, which isn't captured anywhere visible from
        // inside the App Extension sandbox (no Console/log stream output reaches it either) —
        // route panics through tracing instead, so a panic-induced abort still leaves a record
        // in the same log file everything else writes to.
        std::panic::set_hook(Box::new(|info| {
            tracing::error!(panic = %info, "PANIC");
        }));

        guard
    });
}

static DEFAULT_API_BASE_URL_C: OnceCell<CString> = OnceCell::new();

/// Returns a pointer valid for the process lifetime (backed by a `OnceCell`-held
/// `CString`) — unlike the other string-returning exports here, the caller must
/// NOT pass this to `virtue_ios_free_string`.
#[no_mangle]
pub extern "C" fn virtue_ios_default_api_base_url() -> *const c_char {
    DEFAULT_API_BASE_URL_C
        .get_or_init(|| CString::new(DEFAULT_BASE_API_URL).expect("no NUL bytes in URL"))
        .as_ptr()
}

#[no_mangle]
pub extern "C" fn virtue_ios_default_capture_interval_seconds() -> u64 {
    virtue_core::default_capture_interval_seconds()
}

#[no_mangle]
pub extern "C" fn virtue_ios_default_batch_window_seconds() -> u64 {
    virtue_core::default_batch_window_seconds()
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_init(
    config_dir: *const c_char,
    data_dir: *const c_char,
) -> *mut c_char {
    let result = (|| -> Result<()> {
        let config_dir = c_string_or_empty(config_dir);
        let data_dir = c_string_or_empty(data_dir);

        fs::create_dir_all(&config_dir)
            .with_context(|| format!("failed to create config dir {config_dir}"))?;
        fs::create_dir_all(&data_dir)
            .with_context(|| format!("failed to create data dir {data_dir}"))?;
        sanitize_state_dir(Path::new(&data_dir))?;

        if CORE.get().is_none() {
            init_logging(Path::new(&data_dir));

            let state_dir = PathBuf::from(&data_dir);
            let config = build_core_config(&state_dir);
            let state_path = state_dir.join("event_state.json");
            let api = HttpApiClient::new(&config)?;
            let daemon = Daemon::new(config, IosPlatformHooks, api, state_path)
                .map_err(|err| anyhow!("failed to construct daemon: {err}"))?;

            CORE.set(IosCore {
                state_dir,
                daemon: Arc::new(daemon),
                daemon_running: Mutex::new(false),
                status_cache: Mutex::new(None),
            })
            .map_err(|_| anyhow!("core already initialized"))?;
        }

        Ok(())
    })();

    into_c_result(result)
}

/// `server` is a self-hosted server address, or null for the default server
/// (CLIENT-034).
#[no_mangle]
pub extern "C" fn virtue_ios_native_login(
    email: *const c_char,
    password: *const c_char,
    device_name: *const c_char,
    server: *const c_char,
    app_transaction_id: *const c_char,
) -> *mut c_char {
    let result = (|| -> Result<()> {
        let email = c_string_or_empty(email);
        let password = c_string_or_empty(password);
        let device_name = c_string_or_empty(device_name);
        let server = Some(c_string_or_empty(server)).filter(|s| !s.trim().is_empty());
        // Empty when the App Store has none to give (e.g. iOS before 18.4).
        let app_transaction_id = c_string_or_empty(app_transaction_id);
        let core = core()?;
        core.daemon
            .login_with_app_transaction_id(
                &email,
                &password,
                Some(&device_name),
                server.as_deref(),
                Some(app_transaction_id.trim()).filter(|id| !id.is_empty()),
            )
            .map_err(|err| anyhow!(err.to_string()))?;
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_logout() -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?
            .daemon
            .logout()
            .map_err(|err| anyhow!(err.to_string()))?;
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_is_logged_in() -> bool {
    core()
        .map(|core| {
            read_auth_state(&core.state_dir)
                .device_credentials
                .is_some()
        })
        .unwrap_or(false)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_get_device_id() -> *mut c_char {
    let device_id = core().ok().and_then(|core| {
        read_auth_state(&core.state_dir)
            .device_credentials
            .map(|d| d.device_id)
    });

    match device_id {
        Some(value) => CString::new(value)
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut()),
        None => std::ptr::null_mut(),
    }
}

/// Submits `POST /bug-report` (API-042). `contact_email` is treated as unset
/// when blank. `platform_details` is gathered by the Swift side (via
/// `UIDevice`) and passed straight through, mirroring the Android client's
/// Kotlin-side `platformDetails` parameter — unlike Mac/Windows, there's no
/// natural place to shell out for OS version info from this crate. Reads the
/// device's refresh token straight off disk, same disk-fallback approach
/// every other platform's `report-issue` flow uses, so a report can be
/// attributed to this device even if it isn't currently signed in to a fresh
/// `Daemon`; when `include_logs` is true, reads/redacts/trims the last two
/// days of this device's own rotated log files (`<state_dir>/logs`) for the
/// optional attachment.
#[no_mangle]
pub extern "C" fn virtue_ios_native_report_issue(
    message: *const c_char,
    contact_email: *const c_char,
    include_logs: bool,
    platform_details: *const c_char,
) -> *mut c_char {
    let result = (|| -> Result<()> {
        let core = core()?;
        let message = c_string_or_empty(message).trim().to_string();
        if message.is_empty() {
            return Err(anyhow!("message is required"));
        }
        let contact_email = c_string_or_empty(contact_email);
        let contact_email =
            (!contact_email.trim().is_empty()).then(|| contact_email.trim().to_string());
        let platform_details = c_string_or_empty(platform_details);

        let credentials = read_auth_state(&core.state_dir).device_credentials;

        let logs = include_logs
            .then(|| virtue_core::logging::recent_logs(&core.state_dir.join("logs")))
            .flatten();

        let config = build_core_config(&core.state_dir);
        let api = HttpApiClient::new(&config)?;
        api.report_issue(
            credentials.as_ref(),
            &BugReportRequest {
                message: &message,
                contact_email: contact_email.as_deref(),
                platform: "ios",
                app_version: virtue_core::BUILD_LABEL,
                platform_details: Some(&platform_details),
            },
            logs.as_deref(),
        )
        .context("failed to submit bug report")?;
        Ok(())
    })();
    into_c_result(result)
}

/// Returns a JSON-serialized `ServiceStatus` (caller frees with
/// `virtue_ios_free_string`), or null on failure. Built from the state file,
/// not this process's daemon: the Safari extension's daemon runs in another
/// process, and only the file carries what it saves, such as the settings
/// and announcement from its last upload (CLIENT-032, CLIENT-033).
#[no_mangle]
pub extern "C" fn virtue_ios_native_get_status_json() -> *mut c_char {
    let json = (|| -> Result<String> {
        let core = core()?;
        Ok(serde_json::to_string(&status_from_state_file(core)?)?)
    })();

    match json {
        Ok(value) => CString::new(value)
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut()),
        Err(_) => std::ptr::null_mut(),
    }
}

/// The status built from the state file, which is parsed again only when the
/// file changes. The app polls status every 2 s on the main thread, and the
/// file holds every pending screenshot, so parsing it on each poll is slow.
/// It's read with serde rather than `load_state`, since CORE-017's backup of
/// an unparseable file is for the daemon about to overwrite it: a poller would
/// write a fresh copy every 2 s for as long as the file stayed broken.
fn status_from_state_file(core: &IosCore) -> Result<ServiceStatus> {
    let path = core.state_dir.join("event_state.json");
    let stamp = fs::metadata(&path)
        .and_then(|meta| Ok((meta.modified()?, meta.len())))
        .ok();
    let running = core.daemon_running.lock().map(|r| *r).unwrap_or(false);
    let mut cache = core
        .status_cache
        .lock()
        .map_err(|_| anyhow!("status cache lock poisoned"))?;

    let mut status = match (stamp, cache.as_ref()) {
        (Some(stamp), Some((cached_stamp, cached))) if stamp == *cached_stamp => cached.clone(),
        _ => {
            let state: DaemonState = match fs::read(&path) {
                Ok(bytes) if !bytes.is_empty() => {
                    serde_json::from_slice(&bytes).unwrap_or_default()
                }
                _ => DaemonState::default(),
            };
            let status = status::build(&state, &build_core_config(&core.state_dir), running);
            *cache = stamp.map(|stamp| (stamp, status.clone()));
            status
        }
    };
    status.is_running = running;
    Ok(status)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_run_daemon_loop() -> *mut c_char {
    let result = (|| -> Result<()> {
        let core = core()?;
        {
            let mut guard = core
                .daemon_running
                .lock()
                .map_err(|_| anyhow!("daemon state lock poisoned"))?;
            if *guard {
                return Err(anyhow!("daemon already running"));
            }
            *guard = true;
        }

        core.daemon.run_forever();

        if let Ok(mut guard) = core.daemon_running.lock() {
            *guard = false;
        }
        Ok(())
    })();

    into_c_result(result)
}

/// Applies any pending requests and runs exactly one tick, then returns —
/// see `Daemon::tick_once` / CORE-015. This is what the Safari
/// extension's native message handler calls (synchronously, once per
/// `beginRequest`) instead of `virtue_ios_native_run_daemon_loop`: the OS
/// only guarantees that process runs for the duration of one message's
/// round trip, not long enough for a background loop thread to do anything
/// useful.
#[no_mangle]
pub extern "C" fn virtue_ios_native_tick_once() -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?.daemon.tick_once();
        Ok(())
    })();

    into_c_result(result)
}

/// `virtue_ios_native_tick_once`, but forcing a screenshot and an immediate
/// batch upload on this tick (CORE-021). The Safari extension calls this in
/// place of the plain tick when the app has asked for a forced capture.
#[no_mangle]
pub extern "C" fn virtue_ios_native_force_tick_once() -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?.daemon.tick_once_forced();
        Ok(())
    })();

    into_c_result(result)
}

/// Process-lifetime count of NSFW model invocations, for the same
/// memory-diagnostics purpose as `virtue_ios_native_batch_upload_count`.
#[no_mangle]
pub extern "C" fn virtue_ios_native_nsfw_run_count() -> u64 {
    virtue_core::module::screenshot::risk_classifier::nsfw_model_invocation_count()
}

/// Process-lifetime count of successful batch uploads, surfaced to
/// `background.js`'s console via `ProcessDiagnostics` so memory trends can be
/// correlated with capture/classify/upload activity without needing the Rust
/// file logs.
#[no_mangle]
pub extern "C" fn virtue_ios_native_batch_upload_count() -> u64 {
    virtue_core::module::upload::batch_upload_count()
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_stop_daemon() -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?.daemon.request_stop();
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_pause_monitoring(_source: *const c_char) -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?.daemon.request_stop();
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_request_pause_monitoring(source: *const c_char) -> *mut c_char {
    let result = (|| -> Result<()> {
        let core = core()?;
        let source = match c_string_or_empty(source).trim() {
            "" => "ios_pause_button".to_string(),
            value => value.to_string(),
        };
        core.daemon.note_user_stop(&source);
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
pub extern "C" fn virtue_ios_native_request_resume_monitoring() -> *mut c_char {
    let result = (|| -> Result<()> {
        core()?.daemon.note_user_start();
        Ok(())
    })();

    into_c_result(result)
}

#[no_mangle]
/// # Safety
///
/// `value` must have been returned by this library via `CString::into_raw`
/// and must not be freed more than once.
pub unsafe extern "C" fn virtue_ios_free_string(value: *mut c_char) {
    if value.is_null() {
        return;
    }
    let _ = unsafe { CString::from_raw(value) };
}

fn build_core_config(state_dir: &Path) -> Config {
    // The device name passed here is only a placeholder: device registration
    // happens on login, which carries the user-chosen name explicitly.
    Config::new(
        DEFAULT_BASE_API_URL,
        "ios",
        "ios",
        state_dir.to_path_buf(),
        Duration::from_secs(virtue_core::default_capture_interval_seconds()),
        Duration::from_secs(virtue_core::default_batch_window_seconds()),
    )
}

fn sanitize_state_dir(root: &Path) -> Result<()> {
    sanitize_json_file::<Option<DeviceSettings>>(root, "device_settings.json")?;
    Ok(())
}

fn sanitize_json_file<T: DeserializeOwned>(root: &Path, name: &str) -> Result<()> {
    let path = root.join(name);
    if !path.exists() {
        return Ok(());
    }

    let bytes = fs::read(&path).with_context(|| format!("failed reading {}", path.display()))?;
    if bytes.is_empty() {
        return Ok(());
    }

    if serde_json::from_slice::<T>(&bytes).is_ok() {
        return Ok(());
    }

    fs::remove_file(&path).with_context(|| format!("failed removing {}", path.display()))?;
    Ok(())
}

fn read_auth_state(state_dir: &Path) -> AuthState {
    let path = state_dir.join("event_state.json");
    let Ok(bytes) = std::fs::read(&path) else {
        return AuthState::default();
    };
    let Ok(state) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return AuthState::default();
    };
    state
        .get("auth")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

fn core() -> Result<&'static IosCore> {
    CORE.get().ok_or_else(|| anyhow!("core not initialized"))
}

fn c_string_or_empty(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

fn into_c_result(result: Result<()>) -> *mut c_char {
    match result {
        Ok(()) => std::ptr::null_mut(),
        Err(err) => CString::new(format!("{err:#}"))
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // CLIENT-017: setting up logging twice in one process does not fail or panic.
    #[test]
    fn init_logging_is_idempotent_across_repeated_calls() {
        // `virtue_ios_native_init` can legitimately be called more than once per
        // process, and its one-time-setup block guards on `CORE.get().is_none()`
        // before calling `init_logging`. `init_logging` itself must also tolerate
        // more than one call without panicking, since nothing prevents it being
        // reached twice before `CORE` is set on a slow init path.
        let dir =
            std::env::temp_dir().join(format!("virtue-ios-logging-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        init_logging(&dir);
        init_logging(&dir);

        assert!(LOG_GUARD.get().is_some(), "logging should be initialized");

        std::fs::remove_dir_all(&dir).ok();
    }

    // CLIENT-032, CLIENT-033: status comes from the state file, so what the
    // Safari extension's daemon saves there, such as a new announcement,
    // shows without restarting the app.
    #[test]
    fn status_reads_what_another_process_saved() {
        let dir =
            std::env::temp_dir().join(format!("virtue-ios-status-test-{}", std::process::id()));
        let dir_c = CString::new(dir.to_string_lossy().into_owned()).unwrap();
        assert!(virtue_ios_native_init(dir_c.as_ptr(), dir_c.as_ptr()).is_null());

        // As the extension does: a settings refresh saved to the shared file.
        let state_path = dir.join("event_state.json");
        let mut state: DaemonState = virtue_core::load_state(&state_path).unwrap();
        state.upload.settings = Some(DeviceSettings {
            device_id: "d".into(),
            name: "iPhone".into(),
            platform: "ios".into(),
            wrapping_keys: Vec::new(),
            hash_base_url: None,
            feature_flags: Vec::new(),
            announcement: Some(virtue_core::DeviceAnnouncement {
                message: "Update by hand".into(),
                url: None,
                level: virtue_core::AnnouncementLevel::Urgent,
            }),
            dns_filter_domain: None,
        });
        virtue_core::store_state(&state_path, &state).unwrap();

        let read_status = || {
            let json = virtue_ios_native_get_status_json();
            assert!(!json.is_null());
            serde_json::from_str::<serde_json::Value>(
                &unsafe { CString::from_raw(json) }.into_string().unwrap(),
            )
            .unwrap()
        };
        assert_eq!(read_status()["announcement"]["message"], "Update by hand");

        // A later save shows too, though status was already read once.
        if let Some(announcement) = state
            .upload
            .settings
            .as_mut()
            .and_then(|s| s.announcement.as_mut())
        {
            announcement.message = "Update by hand now".into();
        }
        virtue_core::store_state(&state_path, &state).unwrap();
        assert_eq!(
            read_status()["announcement"]["message"],
            "Update by hand now"
        );

        // Polling a broken file reads as signed out and leaves no CORE-017
        // backups behind; those are for the daemon about to overwrite it.
        std::fs::write(&state_path, b"{not json").unwrap();
        assert_eq!(read_status()["is_authenticated"], false);
        read_status();
        let backups = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"))
            .count();
        assert_eq!(backups, 0);

        std::fs::remove_dir_all(&dir).ok();
    }
}
