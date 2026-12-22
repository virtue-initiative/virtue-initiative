import Foundation
import VirtueKit

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_init")
private func virtue_mac_native_init() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_mac_native_request")
private func virtue_mac_native_request(_ request: UnsafePointer<CChar>?)
    -> UnsafeMutablePointer<CChar>?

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

/// Result of a single daemon status poll (CLIENT-015). A running daemon
/// answers with `is_running: true`. When the connection fails for any reason
/// the daemon counts as gone, and the core answers from the saved state with
/// `is_running: false` (CORE-030). A daemon that accepted the connection but
/// failed to answer, such as on a timeout, is alive but busy (e.g. blocked on
/// a login network call).
enum DaemonStatus {
    case running
    case stopped
    case unreachable

    init(reply: CoreReply) {
        switch reply {
        case .status(let status): self = status.isRunning ? .running : .stopped
        case .error("not_running", _, _): self = .stopped
        default: self = .unreachable
        }
    }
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

    /// Sends one CORE-030 request to the core and returns its reply. Goes to
    /// the daemon over its socket, so call it off the main actor. A failure
    /// is logged with its code and details, which the app never shows
    /// (CLIENT-015).
    static func request(_ json: String) -> CoreReply {
        let raw = json.withCString { requestCString in
            consumeOptionalString(virtue_mac_native_request(requestCString))
        }
        let reply = CoreReply.decode(fromJson: raw)
        // `link_pending` is the routine answer while a sign-in waits (CORE-036).
        if let code = reply.errorCode, code != "link_pending",
            code != "not_running" || !isStatusRequest(json)
        {
            NSLog(
                "%@", "Virtue request failed: code=\(code) details=\(reply.errorDetails ?? "")")
        }
        return reply
    }

    /// The status poll runs every 2 s and the core answers it from the saved
    /// state when the daemon is stopped, so a `not_running` there is routine.
    private static func isStatusRequest(_ json: String) -> Bool {
        json == CoreRequest.status
    }

    static func status() -> CoreReply {
        request(CoreRequest.status)
    }

    /// Whether this Mac is signed in, from the daemon or, while it is
    /// stopped, the saved state (CORE-030).
    static func isLoggedIn() -> Bool {
        if case .status(let status) = status() {
            return status.isAuthenticated
        }
        return false
    }

    /// `server` is a self-hosted server address, or nil for the default
    /// server (CLIENT-034).
    static func startLink(deviceName: String, server: String?) -> CoreReply {
        request(CoreRequest.startLink(deviceName: deviceName, server: server))
    }

    /// `deviceCode` is a secret, so the request is never logged.
    static func finishLink(deviceCode: String, deviceName: String, server: String?)
        -> CoreReply
    {
        request(
            CoreRequest.finishLink(deviceCode: deviceCode, deviceName: deviceName, server: server))
    }

    static func logout() -> String? {
        request(CoreRequest.logout).errorMessage
    }

    static func reportIssue(message: String, contactEmail: String?, includeLogs: Bool) -> String? {
        request(
            CoreRequest.reportIssue(
                message: message, contactEmail: contactEmail, includeLogs: includeLogs)
        ).errorMessage
    }

    /// Resumes paused monitoring (CORE-022). Returns the core's message when
    /// it failed, or nil.
    static func requestUserStart() -> String? {
        request(CoreRequest.noteUserStart).errorMessage
    }

    /// Runs a forced capture and waits for its batch to land. The core
    /// answers with the message to show (CLIENT-008), or an error.
    static func forceCapture() -> ForceCaptureResult {
        switch request(CoreRequest.forceCapture) {
        case .captured(_, let message): return .finished(message)
        case let reply: return .failed(reply.errorMessage ?? CoreReply.failedMessage)
        }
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
}
