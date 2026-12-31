use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use jni::errors::ThrowRuntimeExAndDefault;
use jni::objects::{Global, JByteArray, JClass, JString, JValue};
use jni::sys::jstring;
use jni::{jni_sig, jni_str, Env, EnvUnowned, JavaVM};
use once_cell::sync::OnceCell;
use virtue_core::api::HttpApiClient;
use virtue_core::{
    Config, CoreError, CoreResult, Daemon, ErrorCode, LifecycleHooks, Reply, ReportHooks,
    Screenshot, ScreenshotHooks,
};
#[cfg(target_os = "android")]
use virtue_text_detection::OcrError;

static CORE: OnceCell<AndroidCore> = OnceCell::new();
// Kept alive for the process lifetime; dropping it would silently stop the
// background thread that flushes buffered log lines. A dedicated `OnceCell`
// (rather than piggybacking on `CORE`, which has no room to hold a guard)
// still only ever runs its init closure once per process.
static LOG_GUARD: OnceCell<tracing_appender::non_blocking::WorkerGuard> = OnceCell::new();

const DEFAULT_BASE_API_URL: &str = virtue_core::DEFAULT_API_BASE_URL;

const CAPTURE_STATUS_READY: i32 = 0;
const CAPTURE_STATUS_PERMISSION_MISSING: i32 = 1;
const CAPTURE_STATUS_SESSION_UNAVAILABLE: i32 = 2;

/// What `capturePngForDaemon` returns in place of a PNG (CLIENT-041). They
/// match the constants of the same names in
/// `VirtueAccessibilityService.kt`. No PNG is one byte long.
const BROWSER_PROTECTED: [u8; 1] = [1];
const NOTHING_TO_CAPTURE: [u8; 1] = [2];
const OTHER_APP_PROTECTED: [u8; 1] = [3];

type AndroidDaemon = Daemon<AndroidPlatformHooks, HttpApiClient>;

/// How long `nativeRunDaemonLoop` waits for a previous loop that is still
/// shutting down (its final flush uploads over the network) before giving up.
const LOOP_EXIT_WAIT: Duration = Duration::from_secs(15);

/// Where the daemon loop is in its lifecycle. Kotlin starts and stops the
/// loop from different threads without waiting on each other, so this is
/// what keeps a restart from racing the previous loop's shutdown and a
/// `Stop` from outliving the loop it was meant for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum LoopState {
    Idle,
    Running,
    /// A `Stop` has been sent; the loop is still flushing before it exits.
    Stopping,
}

struct AndroidCore {
    daemon: Arc<AndroidDaemon>,
    loop_state: Mutex<LoopState>,
    /// Notified whenever `loop_state` returns to `Idle`.
    loop_idle: Condvar,
}

/// Returns `loop_state` to `Idle` when the loop thread leaves
/// `nativeRunDaemonLoop`, including by panic, so the next start isn't left
/// waiting on a loop that no longer exists.
struct LoopStateReset<'a>(&'a AndroidCore);

impl Drop for LoopStateReset<'_> {
    fn drop(&mut self) {
        let mut guard = self
            .0
            .loop_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = LoopState::Idle;
        self.0.loop_idle.notify_all();
    }
}

#[derive(Clone)]
struct AndroidPlatformHooks {
    java_vm: Arc<JavaVM>,
    screenshot_service_class: Arc<Global<JClass<'static>>>,
}

/// jni 0.22's attachment APIs require the closure's error type to be
/// `From<jni::errors::Error>`, so JNI failures and our own domain failures
/// (e.g. the service handing back a null frame) share one type inside the
/// closure and are flattened into `CoreError` at the boundary.
#[derive(Debug)]
enum CallError {
    Jni(jni::errors::Error),
    Message(String),
}

impl From<jni::errors::Error> for CallError {
    fn from(err: jni::errors::Error) -> Self {
        Self::Jni(err)
    }
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Jni(err) => write!(f, "{err}"),
            Self::Message(msg) => write!(f, "{msg}"),
        }
    }
}

impl AndroidPlatformHooks {
    fn capture_status(&self) -> Result<i32, CoreError> {
        self.java_vm
            .attach_current_thread(|env| -> Result<i32, CallError> {
                Ok(env
                    .call_static_method(
                        &*self.screenshot_service_class,
                        jni_str!("captureStatusForDaemon"),
                        jni_sig!("()I"),
                        &[],
                    )?
                    .i()?)
            })
            .map_err(|err| {
                CoreError::CommandFailed(format!("captureStatusForDaemon failed: {err}"))
            })
    }

    fn capture_png(&self) -> Result<Vec<u8>, CoreError> {
        self.java_vm
            .attach_current_thread(|env| -> Result<Vec<u8>, CallError> {
                let array_obj = env
                    .call_static_method(
                        &*self.screenshot_service_class,
                        jni_str!("capturePngForDaemon"),
                        jni_sig!("()[B"),
                        &[],
                    )?
                    .l()?;

                if array_obj.is_null() {
                    return Err(CallError::Message(
                        "capture frame unavailable from ScreenshotService".to_string(),
                    ));
                }

                let array = env.cast_local::<JByteArray>(array_obj)?;
                Ok(env.convert_byte_array(&array)?)
            })
            .map_err(|err| CoreError::CommandFailed(format!("capturePngForDaemon failed: {err}")))
    }
}

impl ScreenshotHooks for AndroidPlatformHooks {
    fn take_screenshot(&self) -> CoreResult<Screenshot> {
        match self.capture_status()? {
            CAPTURE_STATUS_READY => {
                let bytes = self.capture_png()?;
                if bytes == BROWSER_PROTECTED || bytes == OTHER_APP_PROTECTED {
                    return Err(CoreError::ProtectedScreen {
                        browser: bytes == BROWSER_PROTECTED,
                    });
                }
                if bytes == NOTHING_TO_CAPTURE {
                    return Err(CoreError::NothingToCapture);
                }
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
            other => Err(CoreError::CommandFailed(format!(
                "unexpected capture status code: {other}"
            ))),
        }
    }

    fn is_locked_or_screensaver(&self) -> CoreResult<bool> {
        // Screen off (non-interactive) is the mobile equivalent of a locked/asleep
        // desktop. Fail-safe to `false` (treat as viewable → fall back to the diff gate)
        // when the state can't be read, never silently suppress.
        let interactive =
            self.java_vm
                .attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
                    is_interactive(env)
                });
        match interactive {
            Ok(interactive) => Ok(!interactive),
            Err(_) => Ok(false),
        }
    }
}

impl AndroidPlatformHooks {
    /// `SystemClock.elapsedRealtime()`: milliseconds since boot, INCLUDING time
    /// spent asleep/Doze. Used below as the login-window proxy (Android has no
    /// OS "login" concept — see `get_last_login_utc_ms`).
    fn elapsed_realtime_ms(&self) -> CoreResult<i64> {
        self.java_vm
            .attach_current_thread(|env| -> Result<i64, jni::errors::Error> {
                env.call_static_method(
                    jni_str!("android/os/SystemClock"),
                    jni_str!("elapsedRealtime"),
                    jni_sig!("()J"),
                    &[],
                )?
                .j()
            })
            .map_err(|err| CoreError::CommandFailed(format!("elapsedRealtime failed: {err}")))
    }

    /// `SystemClock.uptimeMillis()`: milliseconds since boot, EXCLUDING time
    /// spent in deep sleep — unlike `elapsed_realtime_ms` above. Feeds only
    /// `lifecycle::tick`'s suspend evidence (CORE-002).
    fn uptime_millis_ms(&self) -> CoreResult<i64> {
        self.java_vm
            .attach_current_thread(|env| -> Result<i64, jni::errors::Error> {
                env.call_static_method(
                    jni_str!("android/os/SystemClock"),
                    jni_str!("uptimeMillis"),
                    jni_sig!("()J"),
                    &[],
                )?
                .j()
            })
            .map_err(|err| CoreError::CommandFailed(format!("uptimeMillis failed: {err}")))
    }
}

impl LifecycleHooks for AndroidPlatformHooks {
    fn get_monotonic_clock_ms(&self) -> CoreResult<i64> {
        self.uptime_millis_ms()
    }

    /// `elapsedRealtime` includes deep sleep. The daemon's own clock runs on
    /// it (CORE-027).
    fn get_boot_clock_ms(&self) -> CoreResult<i64> {
        self.elapsed_realtime_ms()
    }

    // Android has no OS "login" concept; the expected-running window is modeled
    // as "whenever the device is powered on", so login = device boot time.
    fn get_last_login_utc_ms(&self) -> CoreResult<Option<i64>> {
        let uptime_ms = self.elapsed_realtime_ms()?;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|err| CoreError::CommandFailed(format!("system time error: {err}")))?
            .as_millis() as i64;
        Ok(Some(now_ms - uptime_ms))
    }

    // Android gives a foreground service no reliable last-alive record — a
    // logout is never observed here, an accepted gap rather than a false
    // negative being papered over.
    fn get_last_logout_utc_ms(&self) -> CoreResult<Option<i64>> {
        Ok(None)
    }
}

/// Installs the process-wide `tracing` subscriber on first call, writing
/// daily-rotated plain-text logs to `<data_dir>/logs/virtue.<date>.log`.
/// Subsequent calls are no-ops. No runtime override (no `RUST_LOG` on
/// mobile) — the compiled-in default filter for the build type is used
/// directly.
///
/// Uses the same `Builder` with an explicit `.log` suffix every other
/// file-sink platform uses; the bare `rolling::daily` constructor leaves the
/// file name extensionless and panics if the file can't be opened.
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

        // jni's catch_unwind (see `native_result` below) collapses every panic
        // into "Rust panic: non-string panic payload" with no detail once it
        // crosses into the Java exception — this is the only place the real
        // message/location survives, so it needs to be captured here.
        std::panic::set_hook(Box::new(|info| {
            tracing::error!(panic = %info, "daemon thread panicked");
        }));

        guard
    });
}

#[no_mangle]
pub extern "system" fn Java_org_virtueinitiative_virtue_NativeBridge_nativeInit<'l>(
    mut unowned_env: EnvUnowned<'l>,
    _class: JClass<'l>,
    config_dir: JString<'l>,
    data_dir: JString<'l>,
    platform_details: JString<'l>,
) -> jstring {
    native_result(&mut unowned_env, |env| -> Result<()> {
        let config_dir: String = config_dir.to_string();
        let data_dir: String = data_dir.to_string();
        let platform_details: String = platform_details.to_string();

        fs::create_dir_all(&config_dir)
            .with_context(|| format!("failed to create config dir {config_dir}"))?;
        fs::create_dir_all(&data_dir)
            .with_context(|| format!("failed to create data dir {data_dir}"))?;

        if CORE.get().is_none() {
            init_logging(Path::new(&data_dir));

            let java_vm = Arc::new(env.get_java_vm().context("failed to get JavaVM")?);
            // Cache the ScreenshotService class here (main thread → app class loader).
            // Background threads use the system class loader and cannot resolve app classes.
            let class = env
                .find_class(jni_str!("org/virtueinitiative/virtue/ScreenshotService"))
                .context("failed to find ScreenshotService class")?;
            let screenshot_service_class = Arc::new(
                env.new_global_ref(class)
                    .context("failed to create a global ref for ScreenshotService")?,
            );

            // A host build, for the screen story, has the core's own OCR.
            #[cfg(target_os = "android")]
            {
                // Register the OCR callback (once; OnceLock ignores repeat calls).
                // The class is cached here on the main thread; background threads use the
                // global ref so the app class loader is not needed at call time.
                let virtue_ocr_class = env
                    .find_class(jni_str!("org/virtueinitiative/virtue/VirtueOcr"))
                    .context("failed to find VirtueOcr class")?;
                let virtue_ocr_global = Arc::new(
                    env.new_global_ref(virtue_ocr_class)
                        .context("failed to create a global ref for VirtueOcr")?,
                );
                let vm_for_ocr = java_vm.clone();
                virtue_text_detection::android::register_recognize_fn(move |image, language| {
                    vm_for_ocr
                        .attach_current_thread(|ocr_env| -> Result<String, CallError> {
                            let j_bytes = ocr_env.byte_array_from_slice(image)?;
                            let j_lang = JString::new(ocr_env, language.unwrap_or(""))?;
                            let j_str_obj = ocr_env
                                .call_static_method(
                                    &*virtue_ocr_global,
                                    jni_str!("recognizeText"),
                                    jni_sig!("([BLjava/lang/String;)Ljava/lang/String;"),
                                    &[JValue::Object(&j_bytes), JValue::Object(&j_lang)],
                                )?
                                .l()?;
                            Ok(ocr_env.cast_local::<JString>(j_str_obj)?.to_string())
                        })
                        .map_err(|err| OcrError::Recognition(err.to_string()))
                });
            }

            let state_dir = PathBuf::from(&data_dir);
            let config = build_core_config(&state_dir);
            let platform = AndroidPlatformHooks {
                java_vm,
                screenshot_service_class,
            };
            let state_path = state_dir.join("event_state.json");
            let api = HttpApiClient::new(&config)?;
            let report = AndroidReport {
                platform_details,
                log_dir: state_dir.join("logs"),
            };
            let daemon = Daemon::new(config, platform, api, state_path)
                .map_err(|err| anyhow!("failed to construct daemon: {err}"))?
                .with_report_hooks(Arc::new(report));

            CORE.set(AndroidCore {
                daemon: Arc::new(daemon),
                loop_state: Mutex::new(LoopState::Idle),
                loop_idle: Condvar::new(),
            })
            .map_err(|_| anyhow!("core already initialized"))?;
        }

        Ok(())
    })
}

#[no_mangle]
pub extern "system" fn Java_org_virtueinitiative_virtue_NativeBridge_nativeRunDaemonLoop<'l>(
    mut unowned_env: EnvUnowned<'l>,
    _class: JClass<'l>,
) -> jstring {
    native_result(&mut unowned_env, |_env| -> Result<()> {
        let core = core()?;
        {
            let guard = core
                .loop_state
                .lock()
                .map_err(|_| anyhow!("daemon state lock poisoned"))?;
            // Sign Out stops the loop and a quick Sign In restarts it before
            // the old loop has finished its final flush. Wait for it rather
            // than failing, or no loop would run and a `Login` request would
            // time out with "daemon loop unresponsive".
            let (mut guard, _) = core
                .loop_idle
                .wait_timeout_while(guard, LOOP_EXIT_WAIT, |state| *state != LoopState::Idle)
                .map_err(|_| anyhow!("daemon state lock poisoned"))?;
            if *guard != LoopState::Idle {
                return Err(anyhow!("daemon already running"));
            }
            *guard = LoopState::Running;
        }
        let _reset = LoopStateReset(core);

        // The loop starts when the Accessibility service connects, so this
        // is where turning Accessibility back on resumes the stop that
        // turning it off recorded. Only that stop: a "Pause monitoring"
        // stop lasts until the user resumes it (CLIENT-030, CORE-033). A
        // no-op when not stopped. Queued rather than awaited: this thread is
        // the one about to run the loop, so a blocking request would only
        // time out after 30s and delay a `Login` request queued behind it
        // (CORE-022).
        core.daemon.queue_note_user_start("accessibility_off");

        core.daemon.run_forever();
        Ok(())
    })
}

#[no_mangle]
pub extern "system" fn Java_org_virtueinitiative_virtue_NativeBridge_nativeStopDaemon<'l>(
    mut unowned_env: EnvUnowned<'l>,
    _class: JClass<'l>,
) -> jstring {
    native_result(&mut unowned_env, |_env| -> Result<()> {
        let core = core()?;
        let mut guard = core
            .loop_state
            .lock()
            .map_err(|_| anyhow!("daemon state lock poisoned"))?;
        // Kotlin stops unconditionally (e.g. `onDestroy` after a pause), but
        // a `Stop` with no loop to consume it would sit in the queue and end
        // the next loop the moment it starts (CORE-014). One already on its
        // way is enough, too.
        if *guard == LoopState::Running {
            core.daemon.request_stop();
            *guard = LoopState::Stopping;
        }
        Ok(())
    })
}

/// The app's one way to ask the core for anything (CLIENT-015): takes a
/// CORE-030 request as JSON and returns its reply as JSON. Blocks while the
/// request waits on the loop, so Kotlin calls it off the main thread.
#[no_mangle]
pub extern "system" fn Java_org_virtueinitiative_virtue_NativeBridge_nativeRequest<'l>(
    mut unowned_env: EnvUnowned<'l>,
    _class: JClass<'l>,
    request: JString<'l>,
) -> jstring {
    native_string(&mut unowned_env, |_env| {
        let request: String = request.to_string();
        Some(match core() {
            Ok(core) => virtue_core::request::handle_json(&request, |request| {
                let name = request.name();
                let reply = core.daemon.handle(request);
                log_failure(name, &reply);
                reply
            }),
            Err(err) => {
                let reply = Reply::error_details(ErrorCode::NotRunning, err.to_string());
                log_failure("request", &reply);
                reply.to_json()
            }
        })
    })
}

/// CLIENT-015: the app shows a failed request's message; the log keeps the
/// code and details behind it.
fn log_failure(request: &str, reply: &Reply) {
    if let Reply::Error(error) = reply {
        tracing::warn!(
            request,
            code = %error.code,
            details = error.details.as_deref().unwrap_or(""),
            "request failed"
        );
    }
}

/// What Android adds to Report an Issue (CORE-030): the details Kotlin
/// passed to `nativeInit`, and the daemon's own log files.
struct AndroidReport {
    platform_details: String,
    log_dir: PathBuf,
}

impl ReportHooks for AndroidReport {
    fn platform_details(&self) -> String {
        self.platform_details.clone()
    }

    fn recent_logs(&self) -> Option<Vec<u8>> {
        virtue_core::logging::recent_logs(&self.log_dir)
    }
}

pub fn is_interactive(env: &mut Env) -> jni::errors::Result<bool> {
    let activity_thread = env
        .call_static_method(
            jni_str!("android/app/ActivityThread"),
            jni_str!("currentApplication"),
            jni_sig!("()Landroid/app/Application;"),
            &[],
        )?
        .l()?;

    let power_service = env
        .get_static_field(
            jni_str!("android/content/Context"),
            jni_str!("POWER_SERVICE"),
            jni_sig!("Ljava/lang/String;"),
        )?
        .l()?;

    let power_manager = env
        .call_method(
            &activity_thread,
            jni_str!("getSystemService"),
            jni_sig!("(Ljava/lang/String;)Ljava/lang/Object;"),
            &[JValue::Object(&power_service)],
        )?
        .l()?;

    let interactive = env
        .call_method(
            &power_manager,
            jni_str!("isInteractive"),
            jni_sig!("()Z"),
            &[],
        )?
        .z()?;

    Ok(interactive)
}

fn build_core_config(state_dir: &Path) -> Config {
    // The device name passed here is only a placeholder: device registration
    // happens on login, which carries the user-chosen name explicitly.
    Config::new(
        DEFAULT_BASE_API_URL,
        "android",
        "android",
        state_dir.to_path_buf(),
        Duration::from_secs(virtue_core::default_capture_interval_seconds()),
        Duration::from_secs(virtue_core::default_batch_window_seconds()),
    )
}

fn core() -> Result<&'static AndroidCore> {
    CORE.get().ok_or_else(|| anyhow!("core not initialized"))
}

fn to_jstring_result(env: &mut Env, result: Result<()>) -> jstring {
    match result {
        Ok(()) => std::ptr::null_mut(),
        Err(err) => JString::new(env, err.to_string())
            .map(|value| value.into_raw())
            .unwrap_or(std::ptr::null_mut()),
    }
}

/// Shared body for the native methods that follow the "null on success, error
/// message otherwise" convention. `with_env` upgrades the raw JNI pointer and
/// wraps `body` in `catch_unwind`, so a panic throws a Java exception instead
/// of unwinding across the FFI boundary (which was undefined behaviour under
/// the previous jni 0.21 signatures).
fn native_result<F>(unowned: &mut EnvUnowned<'_>, body: F) -> jstring
where
    F: FnOnce(&mut Env) -> Result<()>,
{
    unowned
        .with_env(|env| -> std::result::Result<jstring, jni::errors::Error> {
            let result = body(env);
            Ok(to_jstring_result(env, result))
        })
        .resolve::<ThrowRuntimeExAndDefault>()
}

/// Same, for the methods that return a value rather than an error string.
fn native_string<F>(unowned: &mut EnvUnowned<'_>, body: F) -> jstring
where
    F: FnOnce(&mut Env) -> Option<String>,
{
    unowned
        .with_env(|env| -> std::result::Result<jstring, jni::errors::Error> {
            Ok(match body(env) {
                Some(value) => JString::new(env, value)
                    .map(|value| value.into_raw())
                    .unwrap_or(std::ptr::null_mut()),
                None => std::ptr::null_mut(),
            })
        })
        .resolve::<ThrowRuntimeExAndDefault>()
}

#[cfg(test)]
mod tests {
    use super::*;

    // CLIENT-017: setting up logging twice in one process does not fail or panic.
    #[test]
    fn init_logging_is_idempotent_across_repeated_calls() {
        // `nativeInit` can legitimately be called more than once per process
        // (e.g. the app re-initializing after a config change), and its
        // one-time-setup block guards on `CORE.get().is_none()` before calling
        // `init_logging`. `init_logging` itself must also tolerate more than
        // one call without panicking, since nothing prevents it being reached
        // twice before `CORE` is set on a slow init path.
        let dir = std::env::temp_dir().join(format!(
            "virtue-android-logging-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        init_logging(&dir);
        init_logging(&dir);

        assert!(LOG_GUARD.get().is_some(), "logging should be initialized");

        std::fs::remove_dir_all(&dir).ok();
    }
}
