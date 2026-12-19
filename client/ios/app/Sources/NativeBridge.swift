import Foundation
import VirtueKit

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_init")
private func virtue_ios_native_init(
    _ configDir: UnsafePointer<CChar>?,
    _ dataDir: UnsafePointer<CChar>?,
    _ platformDetails: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_request")
private func virtue_ios_native_request(_ request: UnsafePointer<CChar>?)
    -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_free_string")
private func virtue_ios_free_string(_ value: UnsafeMutablePointer<CChar>?)

enum NativeBridge {
    private static let initLock = NSLock()
    private static var initialized = false

    /// Idempotent, retry-capable init: safe to call from every entry point
    /// (app launch, login, logout, status refresh) since a failed attempt
    /// doesn't permanently brick later calls the way a single one-shot
    /// `initialize` call at app launch would.
    /// `platformDetails` is what Report an Issue sends, such as
    /// "iOS 17.5.1 (iPhone)" (CORE-030).
    @discardableResult
    static func ensureInitialized(configDir: String, dataDir: String, platformDetails: String)
        -> String?
    {
        initLock.lock()
        defer { initLock.unlock() }

        if initialized {
            return nil
        }

        // CLIENT-004: no wipe and retry; the core recovers unreadable state (CORE-017).
        let error = rawInitialize(configDir: configDir, dataDir: dataDir, details: platformDetails)

        if error == nil {
            initialized = true
        }
        return error
    }

    private static func rawInitialize(configDir: String, dataDir: String, details: String)
        -> String?
    {
        callReturningError {
            configDir.withCString { configDirCString in
                dataDir.withCString { dataDirCString in
                    details.withCString { detailsCString in
                        virtue_ios_native_init(configDirCString, dataDirCString, detailsCString)
                    }
                }
            }
        }
    }

    /// Sends one CORE-030 request to the core and returns its reply. A request
    /// that changes the session is applied in one tick on this thread
    /// (CORE-015), which can reach the network, so call it off the main
    /// actor. The Safari extension, a separate process, does the monitoring;
    /// the two take turns through the state file's lock (CORE-016).
    static func request(_ json: String) -> CoreReply {
        let reply = json.withCString { requestCString -> String? in
            guard let ptr = virtue_ios_native_request(requestCString) else {
                return nil
            }
            let value = String(cString: ptr)
            virtue_ios_free_string(ptr)
            return value
        }
        let decoded = CoreReply.decode(fromJson: reply)
        // A reply the app could not read arrives as `failed` with what was
        // received as its details, which only the log gets (CLIENT-015).
        if decoded.errorCode == "failed" {
            NSLog("%@", "Virtue request failed: details=\(decoded.errorDetails ?? "")")
        }
        return decoded
    }

    /// `server` is a self-hosted server address, or nil for the default
    /// server (CLIENT-034).
    static func startLink(deviceName: String, server: String?) -> CoreReply {
        request(CoreRequest.startLink(deviceName: deviceName, server: server))
    }

    /// `deviceCode` is a secret, so the request is never logged.
    /// `appTransactionID` lets the API sign this device out when a parent
    /// withdraws App Store consent (API-072). Nil when there isn't one.
    static func finishLink(
        deviceCode: String, deviceName: String, server: String?, appTransactionID: String?
    ) -> CoreReply {
        request(
            CoreRequest.finishLink(
                deviceCode: deviceCode, deviceName: deviceName, server: server,
                appTransactionID: appTransactionID))
    }

    static func logout() -> String? {
        request(CoreRequest.logout).errorMessage
    }

    /// The core's status, read from the state file the Safari extension
    /// saves to, or nil when it could not be read.
    static func status() -> CoreServiceStatus? {
        if case .status(let status) = request(CoreRequest.status) {
            return status
        }
        return nil
    }

    static func reportIssue(message: String, contactEmail: String?, includeLogs: Bool) -> String? {
        request(
            CoreRequest.reportIssue(
                message: message, contactEmail: contactEmail, includeLogs: includeLogs)
        ).errorMessage
    }

    static func requestPauseMonitoring(source: String) -> String? {
        request(CoreRequest.noteUserStop(source: source)).errorMessage
    }

    static func requestResumeMonitoring() -> String? {
        request(CoreRequest.noteUserStart).errorMessage
    }

    private static func callReturningError(
        _ call: () -> UnsafeMutablePointer<CChar>?
    ) -> String? {
        guard let errorPtr = call() else {
            return nil
        }
        let message = String(cString: errorPtr)
        virtue_ios_free_string(errorPtr)
        return message
    }
}
