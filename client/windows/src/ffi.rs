use std::ffi::{CStr, CString, c_char};
use std::sync::OnceLock;

use anyhow::Result;

use crate::config::ClientPaths;
use crate::resident_monitor;

fn current_paths() -> Result<ClientPaths> {
    ClientPaths::discover()
}

// Keeps the non-blocking writer's flush thread alive for the process
// lifetime; dropping it would silently stop log writes. `OnceLock` makes the
// install idempotent — `virtue_windows_init` can be (and is, per its own
// tests) called more than once per process.
static LOG_GUARD: OnceLock<tracing_appender::non_blocking::WorkerGuard> = OnceLock::new();

/// Installs the process-wide `tracing` subscriber on first call, writing
/// daily-rotated plain-text logs to `<data>\logs\virtue.<date>.log`. Subsequent
/// calls are no-ops — safe to call from every `virtue_windows_init` invocation.
fn init_logging(paths: &ClientPaths) {
    LOG_GUARD.get_or_init(|| {
        if let Err(err) = std::fs::create_dir_all(&paths.log_dir) {
            eprintln!(
                "failed to create logs dir {}: {err}",
                paths.log_dir.display()
            );
        }
        if let Err(err) = virtue_core::logging::prune_old_logs(
            &paths.log_dir,
            &virtue_core::logging::DEFAULT_FILE_LOG_POLICY,
        ) {
            eprintln!("failed to prune old logs: {err}");
        }

        let file_appender = tracing_appender::rolling::Builder::new()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix(virtue_core::logging::DEFAULT_FILE_LOG_POLICY.file_name_prefix)
            .filename_suffix("log")
            .build(&paths.log_dir);

        let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
            tracing_subscriber::EnvFilter::new(virtue_core::logging::default_filter_directive(
                cfg!(debug_assertions),
            ))
        });

        match file_appender {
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
                eprintln!(
                    "failed to open log file in {}: {err}",
                    paths.log_dir.display()
                );
                let (non_blocking, guard) = tracing_appender::non_blocking(std::io::stderr());
                tracing_subscriber::fmt()
                    .with_env_filter(filter)
                    .with_writer(non_blocking)
                    .with_ansi(false)
                    .init();
                guard
            }
        }
    });
}

fn c_string_or_empty(value: *const c_char) -> String {
    if value.is_null() {
        return String::new();
    }

    unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .trim()
        .to_string()
}

fn into_error_ptr(result: Result<()>) -> *mut c_char {
    match result {
        Ok(()) => std::ptr::null_mut(),
        Err(err) => into_owned_c_string(format!("{err:#}")),
    }
}

fn into_owned_c_string(value: String) -> *mut c_char {
    CString::new(value)
        .expect("CString::new should not fail for generated payloads")
        .into_raw()
}

fn ensure_paths_initialized() -> Result<ClientPaths> {
    let paths = ClientPaths::discover()?;
    paths.ensure_dirs()?;
    Ok(paths)
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_init() -> *mut c_char {
    into_error_ptr((|| {
        let paths = ensure_paths_initialized()?;
        init_logging(&paths);
        Ok(())
    })())
}

/// The one way the app reaches the core (CORE-030, CLIENT-015): takes a JSON
/// request and returns its JSON reply.
#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_request(request_json: *const c_char) -> *mut c_char {
    let json = c_string_or_empty(request_json);
    into_owned_c_string(virtue_core::request::handle_json(
        &json,
        resident_monitor::request,
    ))
}

/// What the app shows beside the core's status: the monitor's state and
/// last error, the log directory and the build label (CLIENT-015).
#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_get_monitor_json() -> *mut c_char {
    let info = resident_monitor::monitor_info();
    let json = serde_json::json!({
        "state": info.state,
        "lastError": info.last_error,
        "logDirectory": current_paths().ok().map(|paths| paths.log_dir.display().to_string()),
        "buildLabel": virtue_core::BUILD_LABEL,
    });
    into_owned_c_string(json.to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_start_monitoring() -> *mut c_char {
    into_error_ptr(resident_monitor::start_monitoring())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_stop_monitoring() -> *mut c_char {
    into_error_ptr(resident_monitor::stop_monitoring())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_stop_monitoring_from_tray_exit() -> *mut c_char {
    into_error_ptr(resident_monitor::stop_monitoring_from_tray_exit())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_windows_stop_monitoring_for_os_session_end() -> *mut c_char {
    into_error_ptr(resident_monitor::stop_monitoring_for_os_session_end())
}

#[unsafe(no_mangle)]
/// # Safety
///
/// `value` must have been returned by this library via `CString::into_raw`
/// and must not be freed more than once.
pub unsafe extern "C" fn virtue_windows_free_string(value: *mut c_char) {
    if value.is_null() {
        return;
    }

    let _ = unsafe { CString::from_raw(value) };
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::ffi::OsString;
    use std::sync::{Mutex, OnceLock};
    use uuid::Uuid;

    static TEST_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    fn test_lock() -> &'static Mutex<()> {
        TEST_LOCK.get_or_init(|| Mutex::new(()))
    }

    struct ProgramDataGuard {
        previous: Option<OsString>,
    }

    impl ProgramDataGuard {
        fn set(path: &std::path::Path) -> Self {
            let previous = std::env::var_os("PROGRAMDATA");
            unsafe {
                std::env::set_var("PROGRAMDATA", path);
            }
            Self { previous }
        }
    }

    impl Drop for ProgramDataGuard {
        fn drop(&mut self) {
            match &self.previous {
                Some(value) => unsafe {
                    std::env::set_var("PROGRAMDATA", value);
                },
                None => unsafe {
                    std::env::remove_var("PROGRAMDATA");
                },
            }
        }
    }

    fn temporary_paths(name: &str) -> ClientPaths {
        let base =
            std::env::temp_dir().join(format!("virtue-windows-ffi-{name}-{}", Uuid::new_v4()));
        ClientPaths::from_base_dir(base)
    }

    fn ptr_to_string(ptr: *mut c_char) -> String {
        let value = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe {
            virtue_windows_free_string(ptr);
        }
        value
    }

    fn c_value(value: &str) -> CString {
        CString::new(value).expect("test strings should not contain null bytes")
    }

    // CLIENT-017: setting up logging twice in one process does not fail or panic.
    #[test]
    fn init_logging_is_idempotent_across_repeated_calls() {
        // `virtue_windows_init` (and therefore `init_logging`) can legitimately be
        // called more than once per process — the WinUI app may re-init after a
        // runtime config change. Calling it twice must not panic, and the log
        // directory should exist afterward.
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("logging-idempotent");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        init_logging(&paths);
        init_logging(&paths);

        assert!(LOG_GUARD.get().is_some(), "logging should be initialized");
    }

    // CLIENT-015: strings returned by the native layer are released through it.
    #[test]
    fn ffi_string_can_be_freed() {
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("free");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        let init_ptr = virtue_windows_init();
        assert!(init_ptr.is_null(), "init should succeed");

        let payload = virtue_windows_get_monitor_json();
        assert!(!payload.is_null(), "monitor payload should exist");
        unsafe {
            virtue_windows_free_string(payload);
        }
    }

    fn request(json: &str) -> Value {
        let request = c_value(json);
        let reply = ptr_to_string(virtue_windows_request(request.as_ptr()));
        serde_json::from_str(&reply).expect("valid json")
    }

    // CLIENT-015, CORE-030: with the monitor stopped, status comes from the
    // saved state.
    #[test]
    fn status_is_answered_while_the_monitor_is_stopped() {
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("status");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        let reply = request(r#""Status""#);
        assert_eq!(reply["Status"]["status"]["is_authenticated"], false);
        assert_eq!(reply["Status"]["status"]["is_running"], false);
    }

    // CLIENT-015: the monitor JSON carries state, lastError, logDirectory and
    // buildLabel.
    #[test]
    fn monitor_json_contract_is_stable() {
        let _guard = test_lock().lock().expect("test lock");
        let payload = ptr_to_string(virtue_windows_get_monitor_json());
        let json: Value = serde_json::from_str(&payload).expect("valid json");

        assert_eq!(json["state"], "stopped");
        for key in ["lastError", "logDirectory", "buildLabel"] {
            assert!(json.get(key).is_some(), "missing key: {key}");
        }
    }

    // CLIENT-015: a request that needs the monitor fails with the core's
    // `not_running` code and message when it is not running.
    #[test]
    fn force_capture_fails_when_monitoring_is_not_running() {
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("force");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        let reply = request(r#""ForceCapture""#);
        assert_eq!(reply["Error"]["code"], "not_running");
        assert_eq!(
            reply["Error"]["message"],
            virtue_core::ErrorCode::NotRunning.message()
        );
    }

    // CLIENT-015, CLIENT-011: resuming fails with the core's `not_running`
    // code when monitoring is not running.
    #[test]
    fn resume_fails_when_monitoring_is_not_running() {
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("resume");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        let reply = request(r#""NoteUserStart""#);
        assert_eq!(reply["Error"]["code"], "not_running");
    }

    // CLIENT-015, CORE-030, CORE-032: report issue with a blank message fails
    // with the core's sentence.
    #[test]
    fn report_issue_refuses_a_blank_message() {
        let _guard = test_lock().lock().expect("test lock");
        let paths = temporary_paths("report");
        let _program_data = ProgramDataGuard::set(&paths.base_dir);
        paths.ensure_dirs().expect("ensure dirs");

        let reply = request(r#"{"ReportIssue":{"message":"   ","include_logs":false}}"#);
        assert_eq!(
            reply["Error"]["message"],
            "Describe the issue before sending the report."
        );
    }
}
