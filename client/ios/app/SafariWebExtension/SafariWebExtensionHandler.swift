import Darwin
import Foundation
import SafariServices

private let extensionMessageKey = "message"

/// Extension-process diagnostics, attached to every response sent back to
/// `background.js` so they show up in Safari Web Inspector's JS console
/// (which is reachable from the phone; OS-level logs are not). This is the
/// cheapest way to see, from the failing device itself, how long the App
/// Extension process has been alive and how its resident memory trends
/// right up until the process gets jetsam-killed for memory pressure — the
/// last diagnostics line logged by `background.js` before a gap in console
/// output pinpoints roughly where/when that kill happened.
private enum ProcessDiagnostics {
    static let processStartedAt = Date()

    private static let lock = NSLock()
    private static var requestCount: Int = 0
    private static var screenshotCount: Int = 0

    static func nextRequestCount() -> Int {
        lock.lock()
        defer { lock.unlock() }
        requestCount += 1
        return requestCount
    }

    /// Called from `virtue_ios_capture_png_write` on every frame actually handed
    /// to the Rust daemon for processing — i.e. a real capture+classify cycle,
    /// not just a `capture_frame` message arriving from `content.js` (most of
    /// those don't coincide with the daemon's own capture schedule).
    static func recordScreenshotCaptured() {
        lock.lock()
        defer { lock.unlock() }
        screenshotCount += 1
    }

    /// Resident set size in MB via `task_info(MACH_TASK_BASIC_INFO)`, or -1 if unavailable.
    static func residentMemoryMB() -> Double {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(
            MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size
        )
        let result: kern_return_t = withUnsafeMutablePointer(to: &info) { infoPtr in
            infoPtr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), intPtr, &count)
            }
        }
        guard result == KERN_SUCCESS else { return -1 }
        return Double(info.resident_size) / 1024.0 / 1024.0
    }

    static func snapshot() -> [String: Any] {
        lock.lock()
        let currentScreenshotCount = screenshotCount
        lock.unlock()

        return [
            "diag_mem_mb": (residentMemoryMB() * 100).rounded() / 100,
            "diag_uptime_s": Date().timeIntervalSince(processStartedAt),
            "diag_request_count": nextRequestCount(),
            "diag_daemon_running": SafariSharedStateStore.shared.readDaemonRunning(),
            "diag_screenshot_count": currentScreenshotCount,
            "diag_nsfw_run_count": virtue_ios_native_nsfw_run_count(),
            "diag_batch_upload_count": virtue_ios_native_batch_upload_count(),
        ]
    }
}

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_init")
private func virtue_ios_native_init(
    _ configDir: UnsafePointer<CChar>?,
    _ dataDir: UnsafePointer<CChar>?,
    _ platformDetails: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_tick_once")
private func virtue_ios_native_tick_once() -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_request")
private func virtue_ios_native_request(_ request: UnsafePointer<CChar>?)
    -> UnsafeMutablePointer<CChar>?

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_nsfw_run_count")
private func virtue_ios_native_nsfw_run_count() -> UInt64

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_native_batch_upload_count")
private func virtue_ios_native_batch_upload_count() -> UInt64

// swift-format-ignore: AlwaysUseLowerCamelCase
@_silgen_name("virtue_ios_free_string")
private func virtue_ios_free_string(_ value: UnsafeMutablePointer<CChar>?)

private let captureStateReady = Int32(VirtueShared.captureStateReady)
private let captureStatePermissionMissing = Int32(VirtueShared.captureStatePermissionMissing)
private let captureStateSessionUnavailable = Int32(VirtueShared.captureStateSessionUnavailable)
private let captureStateUnknown = Int32(VirtueShared.captureStateUnknown)
private let captureStateFailed = Int32(VirtueShared.captureStateFailed)

private final class SafariFrameStore {
    static let shared = SafariFrameStore()

    private let lock = NSLock()
    private let frameFileURL: URL?
    private var latestFrame: Data?
    private var lastFrameAt: TimeInterval = 0
    private var lastStateCode: Int32 = captureStateUnknown

    private init() {
        if let root = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: VirtueShared.appGroupID
        ) {
            let frameDir = root.appendingPathComponent("virtue/safari", isDirectory: true)
            try? FileManager.default.createDirectory(
                at: frameDir, withIntermediateDirectories: true)
            frameFileURL = frameDir.appendingPathComponent("latest-frame.png", isDirectory: false)
        } else {
            frameFileURL = nil
        }
    }

    func updateFrame(_ png: Data) {
        let now = Date().timeIntervalSince1970
        lock.lock()
        latestFrame = png
        lastFrameAt = now
        lastStateCode = captureStateReady
        lock.unlock()
        persistFrame(png)
    }

    func updateState(code: Int32, clearFrame: Bool) {
        lock.lock()
        if clearFrame {
            latestFrame = nil
            lastFrameAt = 0
        }
        lastStateCode = code
        lock.unlock()
        if clearFrame {
            clearPersistedFrame()
        }
    }

    func statusCode() -> Int32 {
        lock.lock()
        let hasFreshMemoryFrame =
            latestFrame != nil
            && max(0, Date().timeIntervalSince1970 - lastFrameAt)
                <= VirtueShared.safariFrameFreshnessThresholdSeconds
        let lastStateCode = lastStateCode
        lock.unlock()

        if hasFreshMemoryFrame || hasFreshPersistedFrame() {
            return captureStateReady
        }
        return lastStateCode
    }

    func copyFrame() -> Data? {
        lock.lock()
        let inMemoryFrame = latestFrame
        let frameAge = max(0, Date().timeIntervalSince1970 - lastFrameAt)
        lock.unlock()

        if let inMemoryFrame, frameAge <= VirtueShared.safariFrameFreshnessThresholdSeconds {
            return inMemoryFrame
        }

        guard let persistedFrame = loadPersistedFrameIfFresh() else {
            return nil
        }
        lock.lock()
        latestFrame = persistedFrame
        lastFrameAt = Date().timeIntervalSince1970
        lastStateCode = captureStateReady
        lock.unlock()
        return persistedFrame
    }

    private func persistFrame(_ png: Data) {
        guard let frameFileURL else { return }
        try? png.write(to: frameFileURL, options: [.atomic])
    }

    private func clearPersistedFrame() {
        guard let frameFileURL else { return }
        try? FileManager.default.removeItem(at: frameFileURL)
    }

    private func hasFreshPersistedFrame() -> Bool {
        loadPersistedFrameIfFresh() != nil
    }

    private func loadPersistedFrameIfFresh() -> Data? {
        guard let frameFileURL else { return nil }
        guard
            let attributes = try? FileManager.default.attributesOfItem(atPath: frameFileURL.path),
            let modifiedAt = attributes[.modificationDate] as? Date
        else {
            return nil
        }
        let age = max(0, Date().timeIntervalSince(modifiedAt))
        guard age <= VirtueShared.safariFrameFreshnessThresholdSeconds else {
            return nil
        }
        return try? Data(contentsOf: frameFileURL)
    }
}

private final class SafariSharedStateStore {
    static let shared = SafariSharedStateStore()

    private let lock = NSLock()
    private let defaults = UserDefaults(suiteName: VirtueShared.appGroupID)

    private init() {}

    func markMessage() {
        lock.lock()
        if defaults?.object(forKey: VirtueShared.monitoringEnabledKey) == nil {
            defaults?.set(
                VirtueShared.defaultMonitoringEnabled, forKey: VirtueShared.monitoringEnabledKey)
        }
        defaults?.set(Date().timeIntervalSince1970, forKey: VirtueShared.safariLastMessageAtKey)
        lock.unlock()
    }

    func markFrame(url: String?, title: String?) {
        lock.lock()
        let now = Date().timeIntervalSince1970
        defaults?.set(now, forKey: VirtueShared.safariLastMessageAtKey)
        defaults?.set(now, forKey: VirtueShared.safariLastFrameAtKey)
        if let url, !url.isEmpty {
            defaults?.set(url, forKey: VirtueShared.safariLastURLKey)
        }
        if let title, !title.isEmpty {
            defaults?.set(title, forKey: VirtueShared.safariLastTitleKey)
        }
        defaults?.set(
            VirtueShared.captureStateReady, forKey: VirtueShared.safariCaptureStateCodeKey)
        defaults?.removeObject(forKey: VirtueShared.safariLastErrorKey)
        lock.unlock()
    }

    func markCaptureError(_ error: String, stateCode: Int) {
        lock.lock()
        defaults?.set(Date().timeIntervalSince1970, forKey: VirtueShared.safariLastMessageAtKey)
        defaults?.set(error, forKey: VirtueShared.safariLastErrorKey)
        defaults?.set(stateCode, forKey: VirtueShared.safariCaptureStateCodeKey)
        lock.unlock()
    }

    /// Stores whichever permission facts this message carried; a nil value
    /// means Safari didn't let the extension check, so the last known value
    /// is kept rather than cleared.
    func markPermissions(allSites: Bool?, privateAllowed: Bool?) {
        lock.lock()
        if let allSites {
            defaults?.set(allSites, forKey: VirtueShared.safariAllSitesGrantedKey)
        }
        if let privateAllowed {
            defaults?.set(privateAllowed, forKey: VirtueShared.safariPrivateAllowedKey)
        }
        lock.unlock()
    }

    func readDaemonRunning() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return defaults?.bool(forKey: VirtueShared.safariDaemonRunningKey) ?? false
    }

    func markDaemonState(running: Bool, error: String?) {
        lock.lock()
        defaults?.set(running, forKey: VirtueShared.safariDaemonRunningKey)
        if let error, !error.isEmpty {
            defaults?.set(error, forKey: VirtueShared.safariDaemonLastErrorKey)
        } else {
            defaults?.removeObject(forKey: VirtueShared.safariDaemonLastErrorKey)
        }
        lock.unlock()
    }

    func markCaptureState(_ stateCode: Int) {
        lock.lock()
        defaults?.set(stateCode, forKey: VirtueShared.safariCaptureStateCodeKey)
        lock.unlock()
    }

    func isForceCaptureRequested() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return defaults?.object(forKey: VirtueShared.safariForceCaptureRequestedAtKey) != nil
    }

    func clearForceCaptureRequest() {
        lock.lock()
        defaults?.removeObject(forKey: VirtueShared.safariForceCaptureRequestedAtKey)
        lock.unlock()
    }

    func isMonitoringEnabled() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if defaults?.object(forKey: VirtueShared.monitoringEnabledKey) == nil {
            defaults?.set(
                VirtueShared.defaultMonitoringEnabled, forKey: VirtueShared.monitoringEnabledKey)
        }
        return defaults?.bool(forKey: VirtueShared.monitoringEnabledKey)
            ?? VirtueShared.defaultMonitoringEnabled
    }
}

private final class SafariNativeRuntime {
    static let shared = SafariNativeRuntime()

    private let lock = NSLock()
    private var initialized = false
    private var tickInFlight = false

    private init() {}

    /// Ensures native is initialized, then schedules exactly one bounded
    /// tick. `beginRequest`'s `completeRequest` round trip has to return
    /// within whatever window WebKit gives `sendNativeMessage` (undocumented,
    /// but observed to be a low single-digit number of seconds — well under
    /// what a cold model load + network upload can take), so the tick itself
    /// runs inside `ProcessInfo.performExpiringActivity`, which asks the OS
    /// for extra background time *after* this method (and therefore
    /// `completeRequest`) has already returned. These are two different
    /// budgets: `performExpiringActivity` extends how long the process may
    /// keep running, not how long WebKit waits for the reply — see SPEC.md
    /// CORE-015 and `architecture.md` for why there's no persistent daemon loop
    /// here at all (unlike Linux/Mac/Windows/Android, or the app target's own
    /// temporary loop).
    ///
    /// `Daemon::tick_once` is documented as not callable concurrently with
    /// itself — it panics if it is (it shares `run_forever`'s single-request-
    /// receiver guard). Since messages can arrive faster than one tick takes
    /// to finish, `tickInFlight` skips scheduling a new tick while one is
    /// still running; the frame a skipped `capture_frame` call carried is
    /// already latched into `SafariFrameStore` before this is ever called,
    /// so nothing is lost — the next tick to actually run picks up whatever
    /// the latest stored frame is.
    ///
    /// `forceCapture` sends a `ForceCapture` request instead of the plain
    /// tick; the core applies it in one tick of its own (CORE-021, CORE-030).
    /// Returns whether a tick was actually scheduled, so a caller can hold
    /// on to a force request that a busy tick skipped.
    @discardableResult
    func ensureInitializedAndTick(forceCapture: Bool = false) -> Bool {
        if let initError = initializeIfNeeded() {
            SafariFrameStore.shared.updateState(code: captureStateUnknown, clearFrame: true)
            SafariSharedStateStore.shared.markCaptureError(
                "native_init_failed: \(initError)",
                stateCode: VirtueShared.captureStateUnknown
            )
            return false
        }

        lock.lock()
        if tickInFlight {
            lock.unlock()
            return false
        }
        tickInFlight = true
        lock.unlock()

        SafariSharedStateStore.shared.markDaemonState(running: true, error: nil)

        ProcessInfo.processInfo.performExpiringActivity(
            withReason: "org.virtueinitiative.ios.safari.tick"
        ) { [weak self] expired in
            guard let self else { return }

            // `expired == true` means the system is telling us our extra time
            // is up. `virtue_ios_native_tick_once()` is one opaque blocking
            // FFI call with no cooperative-cancellation hook, so there's
            // nothing to do here but let it run its course (or get killed) —
            // this callback fires on whichever invocation is still pending,
            // not a fresh one, so it must not re-enter the FFI call or clear
            // `tickInFlight` out from under a call that's still in progress.
            guard !expired else { return }

            var tickMessage: String?
            if forceCapture {
                tickMessage = Self.forceCapture()
            } else if let tickError = virtue_ios_native_tick_once() {
                tickMessage = String(cString: tickError)
                virtue_ios_free_string(tickError)
            }
            SafariSharedStateStore.shared.markDaemonState(running: false, error: tickMessage)

            self.lock.lock()
            self.tickInFlight = false
            self.lock.unlock()
        }
        return true
    }

    /// Sends the core a `ForceCapture` request (CORE-030) and returns the
    /// message of an `Error` reply, or nil for any other reply.
    private static func forceCapture() -> String? {
        guard let replyPtr = virtue_ios_native_request("\"ForceCapture\"") else {
            return "the native layer returned no reply"
        }
        let reply = String(cString: replyPtr)
        virtue_ios_free_string(replyPtr)
        guard
            let object = try? JSONSerialization.jsonObject(with: Data(reply.utf8))
                as? [String: Any],
            let error = object["Error"] as? [String: Any]
        else {
            return nil
        }
        return error["message"] as? String ?? "request failed"
    }

    private func initializeIfNeeded() -> String? {
        lock.lock()
        if initialized {
            lock.unlock()
            return nil
        }
        lock.unlock()

        guard
            let root = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: VirtueShared.appGroupID
            )
        else {
            return "missing app group container"
        }

        let configDir = root.appendingPathComponent("virtue/config", isDirectory: true)
        let dataDir = root.appendingPathComponent("virtue/data", isDirectory: true)

        do {
            try FileManager.default.createDirectory(
                at: configDir, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        } catch {
            return "failed to prepare runtime storage: \(error.localizedDescription)"
        }

        // The extension sends no issue reports, so it has no platform
        // details to give.
        let initError = configDir.path.withCString { configCString in
            dataDir.path.withCString { dataCString in
                virtue_ios_native_init(configCString, dataCString, "")
            }
        }

        if let initError {
            let message = String(cString: initError)
            virtue_ios_free_string(initError)
            return message
        }

        lock.lock()
        initialized = true
        lock.unlock()
        return nil
    }
}

// swift-format-ignore: AlwaysUseLowerCamelCase
@_cdecl("virtue_ios_capture_status")
public func virtue_ios_capture_status() -> Int32 {
    SafariFrameStore.shared.statusCode()
}

// swift-format-ignore: AlwaysUseLowerCamelCase
@_cdecl("virtue_ios_capture_png_write")
public func virtue_ios_capture_png_write(
    _ outBuffer: UnsafeMutablePointer<UnsafePointer<UInt8>?>?,
    _ outLength: UnsafeMutablePointer<Int>?
) -> Int32 {
    guard let outBuffer, let outLength else {
        return -1
    }
    guard let frame = SafariFrameStore.shared.copyFrame() else {
        return 1
    }

    let raw = malloc(frame.count)
    guard let raw else {
        return -2
    }
    frame.copyBytes(to: raw.assumingMemoryBound(to: UInt8.self), count: frame.count)
    outBuffer.pointee = UnsafePointer(raw.assumingMemoryBound(to: UInt8.self))
    outLength.pointee = frame.count
    ProcessDiagnostics.recordScreenshotCaptured()
    return 0
}

// swift-format-ignore: AlwaysUseLowerCamelCase
@_cdecl("virtue_ios_capture_png_release")
public func virtue_ios_capture_png_release(_ buffer: UnsafePointer<UInt8>?, _ length: Int) {
    _ = length
    guard let buffer else { return }
    free(UnsafeMutableRawPointer(mutating: buffer))
}

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        var responsePayload = handleRequest(context)
        responsePayload.merge(ProcessDiagnostics.snapshot()) { current, _ in current }
        let response = NSExtensionItem()
        response.userInfo = [extensionMessageKey: responsePayload]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    private func handleRequest(_ context: NSExtensionContext) -> [String: Any] {
        SafariSharedStateStore.shared.markMessage()

        let payload =
            (context.inputItems.first as? NSExtensionItem)?
            .userInfo?[extensionMessageKey] as? [String: Any]
        SafariSharedStateStore.shared.markPermissions(
            allSites: payload?["all_sites"] as? Bool,
            privateAllowed: payload?["private_allowed"] as? Bool
        )

        if !SafariSharedStateStore.shared.isMonitoringEnabled() {
            SafariFrameStore.shared.updateState(code: captureStateUnknown, clearFrame: true)
            SafariSharedStateStore.shared.markCaptureState(VirtueShared.captureStateUnknown)
            return ["ok": true, "paused": true]
        }

        guard let payload else {
            return ["ok": false, "error": "missing_payload"]
        }

        let type = payload["type"] as? String ?? "unknown"
        switch type {
        case "capture_frame":
            return handleCaptureFrame(payload)
        case "capture_error":
            let errorMessage = payload["error"] as? String ?? "capture_error"
            let stateCode = classifyCaptureError(errorMessage)
            SafariFrameStore.shared.updateState(code: stateCode, clearFrame: true)
            SafariSharedStateStore.shared.markCaptureError(
                errorMessage,
                stateCode: Int(stateCode)
            )
            return ["ok": true]
        case "ping":
            // A ping only says there is no page to capture. It must not hide a
            // failure: only a fresh frame clears one (CORE-003).
            let current = SafariFrameStore.shared.statusCode()
            if current != captureStatePermissionMissing && current != captureStateFailed {
                SafariFrameStore.shared.updateState(
                    code: captureStateSessionUnavailable, clearFrame: false)
                SafariSharedStateStore.shared.markCaptureState(
                    VirtueShared.captureStateSessionUnavailable)
            }
            SafariNativeRuntime.shared.ensureInitializedAndTick()
            return ["ok": true]
        default:
            return ["ok": false, "error": "unsupported_type", "type": type]
        }
    }

    private func handleCaptureFrame(_ payload: [String: Any]) -> [String: Any] {
        guard let png = decodePNG(payload) else {
            SafariFrameStore.shared.updateState(
                code: captureStateFailed, clearFrame: true)
            SafariSharedStateStore.shared.markCaptureError(
                "invalid_frame_payload",
                stateCode: VirtueShared.captureStateFailed
            )
            return ["ok": false, "error": "invalid_frame_payload"]
        }

        SafariFrameStore.shared.updateFrame(png)
        SafariSharedStateStore.shared.markFrame(
            url: payload["url"] as? String,
            title: payload["title"] as? String
        )
        // Only a message carrying a fresh frame can satisfy a force request.
        // It stays set until a tick is actually scheduled with it.
        let forceCapture = SafariSharedStateStore.shared.isForceCaptureRequested()
        if SafariNativeRuntime.shared.ensureInitializedAndTick(forceCapture: forceCapture),
            forceCapture
        {
            SafariSharedStateStore.shared.clearForceCaptureRequest()
        }

        return ["ok": true, "bytes": png.count]
    }

    private func decodePNG(_ payload: [String: Any]) -> Data? {
        if let pngBase64 = payload["png_base64"] as? String {
            return Data(base64Encoded: pngBase64, options: [.ignoreUnknownCharacters])
        }

        if let dataURL = payload["png_data_url"] as? String {
            let parts = dataURL.split(
                separator: ",", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2 else {
                return nil
            }
            return Data(
                base64Encoded: String(parts[1]),
                options: [.ignoreUnknownCharacters]
            )
        }

        return nil
    }

    private func classifyCaptureError(_ message: String) -> Int32 {
        let normalized = message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if normalized.contains("permission")
            || normalized.contains("denied")
            || normalized.contains("not allowed")
            || normalized.contains("not enabled")
            || normalized.contains("extension")
                && normalized.contains("disabled")
        {
            return captureStatePermissionMissing
        }
        return captureStateFailed
    }
}
