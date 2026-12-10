use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::{Path, PathBuf};

use anyhow::{Result, anyhow};
use once_cell::sync::OnceCell;
use virtue_core::{ErrorCode, Reply, Request};
use virtue_mac_platform::capture::{
    AccessCheck, CHECK_ACCESS_TIMEOUT, check_access_in_new_process, request_screen_capture_access,
};
use virtue_mac_platform::config::ClientPaths;
use virtue_mac_platform::launch_agent;

static CORE: OnceCell<MacCore> = OnceCell::new();

struct MacCore {
    paths: ClientPaths,
}

/// Initialize the FFI layer, resolving the same OS-standard directories the
/// daemon uses (`~/.config/virtue`, `~/Library/Application Support/virtue`,
/// `~/Library/LaunchAgents`, `~/Library/Logs`). Unlike iOS, macOS is
/// unsandboxed, so these paths don't need to be supplied by the caller.
#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_init() -> *mut c_char {
    let result = (|| -> Result<()> {
        let paths = ClientPaths::discover()?;
        paths.ensure_dirs()?;
        if CORE.get().is_none() {
            CORE.set(MacCore { paths })
                .map_err(|_| anyhow!("core already initialized"))?;
        }
        Ok(())
    })();
    into_c_result(result)
}

/// The one way the app reaches the core (CORE-030, CLIENT-015): takes a JSON
/// request and returns its JSON reply, which the caller frees with
/// `virtue_mac_native_free_string`. Goes to the daemon over its socket, or,
/// when the daemon is not running, is answered from the saved state.
#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_request(request_json: *const c_char) -> *mut c_char {
    let json = c_string_or_empty(request_json);
    let reply = match core() {
        Ok(core) => virtue_core::request::handle_json(&json, |request| {
            virtue_mac_platform::config::request(&core.paths, request)
        }),
        Err(err) => Reply::error_details(ErrorCode::Failed, format!("{err:#}")).to_json(),
    };
    string_to_c(reply)
}

/// Fresh answer from a new `virtue-daemon` process, since macOS answers each
/// process only once (CLIENT-025): "granted", "denied", or "failed: <cause>"
/// when the check gave no answer.
#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_check_capture_permission_now(
    daemon_exe_path: *const c_char,
) -> *mut c_char {
    let exe = c_string_or_empty(daemon_exe_path);
    let answer = match check_access_in_new_process(Path::new(&exe), CHECK_ACCESS_TIMEOUT) {
        AccessCheck::Granted => "granted".to_string(),
        AccessCheck::Denied => "denied".to_string(),
        AccessCheck::Failed(cause) => format!("failed: {cause}"),
    };
    string_to_c(answer)
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_request_capture_permission() -> bool {
    request_screen_capture_access()
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_ensure_daemon_running(
    daemon_exe_path: *const c_char,
) -> *mut c_char {
    let result = (|| -> Result<()> {
        let core = core()?;
        let exe = c_string_or_empty(daemon_exe_path);
        launch_agent::ensure_agent_running(&core.paths, Path::new(&exe))
    })();
    into_c_result(result)
}

/// Quit's stop of the daemon (CLIENT-011). With `user_initiated` (signed in
/// and not paused), first records the user stop, and fails, changing
/// nothing, when it could not be recorded. Then unloads the agent, so
/// nothing runs from the app once it has quit; its daemon sends what it can
/// on the way out (CORE-014). The stop is in the state file, so the next
/// launch starts paused (CORE-033).
#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_stop_daemon(user_initiated: bool) -> *mut c_char {
    let result = (|| -> Result<()> {
        let core = core()?;
        if user_initiated {
            // Replies once the stop is saved, and fails when it was not, so
            // monitoring is left running (CORE-011, CLIENT-011).
            let stop = Request::NoteUserStop {
                source: "mac_app_stop".to_string(),
            };
            if let Reply::Error(error) = virtue_mac_platform::config::request(&core.paths, stop) {
                virtue_core::logging::log_warning(
                    "could not record the stop",
                    Some(&format!(
                        "{}: {}",
                        error.code,
                        error.details.unwrap_or_default()
                    )),
                );
                return Err(anyhow!(error.message));
            }
            // Recorded: the stop is in force even if the agent stays loaded,
            // so this is no reason to keep the app open.
            if let Err(err) = launch_agent::stop_agent(&core.paths) {
                virtue_core::logging::log_warning(
                    "stopped monitoring, but the agent stayed loaded",
                    Some(&format!("{err:#}")),
                );
            }
            return Ok(());
        }
        launch_agent::stop_agent(&core.paths)
    })();
    into_c_result(result)
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_agent_is_registered() -> bool {
    core().map(agent_is_registered).unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_get_build_label() -> *mut c_char {
    string_to_c(virtue_core::BUILD_LABEL.to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_default_device_name() -> *mut c_char {
    string_to_c(virtue_mac_platform::config::default_device_name())
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_default_capture_interval_seconds() -> u64 {
    virtue_core::default_capture_interval_seconds()
}

#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_default_batch_window_seconds() -> u64 {
    virtue_core::default_batch_window_seconds()
}

/// Resolve the daemon executable bundled inside the app at
/// `Contents/MacOS/virtue-daemon`, given the app bundle path
/// (`Bundle.main.bundlePath` on the Swift side).
#[unsafe(no_mangle)]
pub extern "C" fn virtue_mac_native_daemon_exe_path(app_bundle_path: *const c_char) -> *mut c_char {
    let bundle = c_string_or_empty(app_bundle_path);
    let path: PathBuf = Path::new(&bundle)
        .join("Contents")
        .join("MacOS")
        .join("virtue-daemon");
    string_to_c(path.display().to_string())
}

/// # Safety
///
/// `value` must have been returned by this library via `CString::into_raw`
/// and must not be freed more than once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn virtue_mac_native_free_string(value: *mut c_char) {
    if value.is_null() {
        return;
    }
    let _ = unsafe { CString::from_raw(value) };
}

fn agent_is_registered(core: &MacCore) -> bool {
    core.paths.launch_agent_file.exists() || launch_agent::is_agent_loaded().unwrap_or(false)
}

fn core() -> Result<&'static MacCore> {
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

fn string_to_c(value: String) -> *mut c_char {
    CString::new(value)
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

fn into_c_result(result: Result<()>) -> *mut c_char {
    match result {
        Ok(()) => std::ptr::null_mut(),
        Err(err) => string_to_c(format!("{err:#}")),
    }
}
