import Foundation

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_init")
private func virtue_mac_native_init() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_login")
private func virtue_mac_native_login(
    _ email: UnsafePointer<CChar>?,
    _ password: UnsafePointer<CChar>?,
    _ deviceName: UnsafePointer<CChar>?,
    _ server: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_logout")
private func virtue_mac_native_logout() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_report_issue")
private func virtue_mac_native_report_issue(
    _ message: UnsafePointer<CChar>?,
    _ contactEmail: UnsafePointer<CChar>?,
    _ includeLogs: Bool
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_is_logged_in")
private func virtue_mac_native_is_logged_in() -> Bool

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_get_device_id")
private func virtue_mac_native_get_device_id() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_get_account_email")
private func virtue_mac_native_get_account_email() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_get_remembered_server")
private func virtue_mac_native_get_remembered_server() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_get_status_json")
private func virtue_mac_native_get_status_json() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_poll_daemon_status")
private func virtue_mac_native_poll_daemon_status() -> Int32

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_request_user_stop")
private func virtue_mac_native_request_user_stop(
    _ source: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_request_user_start")
private func virtue_mac_native_request_user_start() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_force_capture")
private func virtue_mac_native_force_capture() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_check_capture_permission_now")
private func virtue_mac_native_check_capture_permission_now(
    _ daemonExePath: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_request_capture_permission")
private func virtue_mac_native_request_capture_permission() -> Bool

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_ensure_daemon_running")
private func virtue_mac_native_ensure_daemon_running(
    _ daemonExePath: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_stop_daemon")
private func virtue_mac_native_stop_daemon(_ userInitiated: Bool) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_agent_is_registered")
private func virtue_mac_native_agent_is_registered() -> Bool

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_get_build_label")
private func virtue_mac_native_get_build_label() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_default_device_name")
private func virtue_mac_native_default_device_name() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_default_capture_interval_seconds")
private func virtue_mac_native_default_capture_interval_seconds() -> UInt64

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_default_batch_window_seconds")
private func virtue_mac_native_default_batch_window_seconds() -> UInt64

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_daemon_exe_path")
private func virtue_mac_native_daemon_exe_path(
    _ appBundlePath: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_free_string")
private func virtue_mac_native_free_string(_ value: UnsafeMutablePointer<CChar>?)

/// Result of a single daemon status poll. The daemon's lifecycle module
/// always reports `is_running: true` when it can answer a `StatusRequest`,
/// so the meaningful distinction is *how* the poll failed: a refused
/// connection means the daemon is genuinely gone, while a timeout means it
/// is alive but busy (e.g. blocked on a login network call).
enum DaemonStatus: Int32 {
    case running = 0
    case stopped = 1
    case unreachable = 2
}

/// `{"outcome": …, "message": …}` on success, `{"error": …}` on failure —
/// the shape `virtue_mac_native_force_capture` returns.
private struct ForceCaptureReport: Decodable {
    let outcome: String?
    let message: String?
    let error: String?
}

/// A Screen Recording check from a new process (CLIENT-025).
enum ScreenRecordingCheck {
    case granted
    case denied
    /// The check gave no answer (failed to start, timed out); not a denial.
    case failed(String)
}

/// What a "Test Screenshot" run ended up doing, ready to show the user.
enum ForceCaptureResult {
    /// The capture ran; the message says whether it uploaded, was gated, or
    /// is still in flight.
    case finished(String)
    case failed(String)
}

enum NativeBridge {
    static func initialize() -> String? {
        callReturningError {
            virtue_mac_native_init()
        }
    }

    /// `server` is a self-hosted server address, or nil for the default
    /// server (CLIENT-034).
    static func login(email: String, password: String, deviceName: String, server: String?)
        -> String?
    {
        callReturningError {
            email.withCString { emailCString in
                password.withCString { passwordCString in
                    deviceName.withCString { deviceNameCString in
                        withOptionalCString(server) { serverCString in
                            virtue_mac_native_login(
                                emailCString, passwordCString, deviceNameCString, serverCString)
                        }
                    }
                }
            }
        }
    }

    static func logout() -> String? {
        callReturningError {
            virtue_mac_native_logout()
        }
    }

    static func reportIssue(message: String, contactEmail: String?, includeLogs: Bool) -> String? {
        callReturningError {
            message.withCString { messageCString in
                withOptionalCString(contactEmail) { contactEmailCString in
                    virtue_mac_native_report_issue(messageCString, contactEmailCString, includeLogs)
                }
            }
        }
    }

    static func isLoggedIn() -> Bool {
        virtue_mac_native_is_logged_in()
    }

    static func getDeviceId() -> String? {
        consumeOptionalString(virtue_mac_native_get_device_id())
    }

    static func getStatusJson() -> String? {
        consumeOptionalString(virtue_mac_native_get_status_json())
    }

    static func getAccountEmail() -> String? {
        consumeOptionalString(virtue_mac_native_get_account_email())
    }

    /// The core's remembered server, or nil for the default (CLIENT-034).
    static func getRememberedServer() -> String? {
        consumeOptionalString(virtue_mac_native_get_remembered_server())
    }

    static func pollDaemonStatus() -> DaemonStatus {
        DaemonStatus(rawValue: virtue_mac_native_poll_daemon_status()) ?? .stopped
    }

    static func requestUserStop(source: String) -> String? {
        callReturningError {
            source.withCString { sourceCString in
                virtue_mac_native_request_user_stop(sourceCString)
            }
        }
    }

    /// Resumes paused monitoring (CORE-022). Returns the error, or nil.
    static func requestUserStart() -> String? {
        callReturningError {
            virtue_mac_native_request_user_start()
        }
    }

    /// Runs a forced capture and waits for its batch to land. The native side
    /// answers with the message to show — either the shared outcome wording
    /// from `virtue_core::force_capture`, or an error.
    static func forceCapture() -> ForceCaptureResult {
        guard let json = consumeOptionalString(virtue_mac_native_force_capture()),
            let data = json.data(using: .utf8),
            let payload = try? JSONDecoder().decode(ForceCaptureReport.self, from: data)
        else {
            return .failed("the native layer returned no result")
        }
        if let error = payload.error {
            return .failed(error)
        }
        return .finished(payload.message ?? "Test screenshot finished.")
    }

    /// Asks a new daemon process, so a change made while the app runs shows
    /// up. Spawns a process, so call it off the main actor.
    static func checkCapturePermissionNow(daemonExePath: String) -> ScreenRecordingCheck {
        let answer = daemonExePath.withCString { pathCString in
            consumeOptionalString(virtue_mac_native_check_capture_permission_now(pathCString))
        }
        switch answer {
        case "granted": return .granted
        case "denied": return .denied
        default: return .failed(answer ?? "no answer")
        }
    }

    static func requestCapturePermission() -> Bool {
        virtue_mac_native_request_capture_permission()
    }

    static func ensureDaemonRunning(daemonExePath: String) -> String? {
        callReturningError {
            daemonExePath.withCString { pathCString in
                virtue_mac_native_ensure_daemon_running(pathCString)
            }
        }
    }

    static func stopDaemon(userInitiated: Bool) -> String? {
        callReturningError {
            virtue_mac_native_stop_daemon(userInitiated)
        }
    }

    static func agentIsRegistered() -> Bool {
        virtue_mac_native_agent_is_registered()
    }

    static func getBuildLabel() -> String {
        consumeOptionalString(virtue_mac_native_get_build_label()) ?? "unknown"
    }

    static func defaultDeviceName() -> String {
        consumeOptionalString(virtue_mac_native_default_device_name()) ?? "mac-device"
    }

    static func defaultCaptureIntervalSeconds() -> UInt64 {
        virtue_mac_native_default_capture_interval_seconds()
    }

    static func defaultBatchWindowSeconds() -> UInt64 {
        virtue_mac_native_default_batch_window_seconds()
    }

    static func daemonExePath(appBundlePath: String) -> String {
        appBundlePath.withCString { pathCString in
            consumeOptionalString(virtue_mac_native_daemon_exe_path(pathCString)) ?? ""
        }
    }

    private static func consumeOptionalString(_ ptr: UnsafeMutablePointer<CChar>?) -> String? {
        guard let ptr else {
            return nil
        }
        let value = String(cString: ptr)
        virtue_mac_native_free_string(ptr)
        return value
    }

    private static func callReturningError(
        _ call: () -> UnsafeMutablePointer<CChar>?
    ) -> String? {
        consumeOptionalString(call())
    }

    private static func withOptionalCString<Result>(
        _ value: String?,
        _ body: (UnsafePointer<CChar>?) -> Result
    ) -> Result {
        guard let value else {
            return body(nil)
        }
        return value.withCString(body)
    }
}
