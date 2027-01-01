import AppKit
import Combine
import Foundation
import ServiceManagement
import VirtueKit

/// Faithfully ports `main.rs`'s tray event loop state machine: the daemon
/// poll cadence, the `STOPPED_TIMEOUT` grace period that tolerates a brief
/// launchd restart race, the "Unreachable" (alive-but-busy) distinction, and
/// the post-relaunch grace window. Getting this wrong means the UI could
/// flicker "stopped" during a normal launchd restart or a slow post-wake
/// batch flush.
@MainActor
final class MonitoringCoordinator: ObservableObject {
    private static let statusPollInterval: TimeInterval = 2
    private static let stoppedTimeout: TimeInterval = 20
    private static let postRelaunchGrace: TimeInterval = 30
    /// How often to re-check Screen Recording while no window is open, for
    /// the menu bar's Test Screenshot (CLIENT-025).
    private static let hiddenScreenRecordingCheckInterval: TimeInterval = 30
    /// The main window's scene id. SwiftUI names its `NSWindow` after it.
    nonisolated static let mainWindowID = "main"

    @Published var email: String = ""
    @Published var password: String = ""
    @Published var deviceName: String = ""
    /// The sign-in form's "Custom server URL" box, blank for the default
    /// server. Starts from the last sign-in (CLIENT-034).
    @Published var serverAddress: String = ""
    /// Whether the sign-in form's Advanced section, which holds that box, is
    /// open. Closing it clears the box, so a hidden value never applies
    /// (CLIENT-034).
    @Published var advancedExpanded: Bool = false {
        didSet {
            if !advancedExpanded {
                serverAddress = ""
                loginError = nil
            }
        }
    }

    @Published private(set) var loggedIn: Bool = false
    @Published private(set) var isSigningIn: Bool = false
    @Published private(set) var isSigningOut: Bool = false
    @Published private(set) var loginError: String?
    @Published private(set) var deviceId: String = VText.t("apple.kit.value_none")
    @Published private(set) var accountEmail: String?

    @Published private(set) var daemonStatus: DaemonStatus = .stopped
    @Published private(set) var unexpectedStopMessage: String?
    /// Screen Recording is off. macOS has already been asked (once, at
    /// launch); from here the user turns it on in System Settings.
    @Published private(set) var needsScreenRecording: Bool = false

    @Published private(set) var pendingRequestCount: Int = 0
    @Published private(set) var lastLoopAt: String = VText.t("apple.kit.value_none")
    /// The full shared status payload (CORE-010) the Status Details sheet
    /// renders. The scalars above stay for the main window's own bindings.
    @Published private(set) var coreStatus: CoreServiceStatus?

    /// Read once at launch, after registering: `SMAppService.status` is a
    /// synchronous call to a system service, too slow for a view body that
    /// re-renders every poll.
    private(set) var opensAtLogin = false

    /// Why the last Resume Monitoring failed, shown in the Paused area
    /// (CLIENT-011).
    @Published private(set) var resumeError: String?
    @Published private(set) var isResuming: Bool = false

    @Published private(set) var isForceCapturing: Bool = false
    @Published private(set) var forceCaptureMessage: String?

    let buildLabel = NativeBridge.getBuildLabel()

    private var statusTimer: Timer?
    private var isPolling = false
    private var lastScreenRecordingCheck: Date?
    /// `VirtueBuildLabel` as it was on disk when this process launched, for
    /// detecting that the bundle has since been replaced. See
    /// `checkForReplacedBundle`.
    private let launchedBuildLabel =
        Bundle.main.object(forInfoDictionaryKey: "VirtueBuildLabel") as? String ?? ""
    private var pendingReplacedBundleLabel: String?
    /// One-shot: `openApplication` is async and the poll fires every 2s, so
    /// without this a slow handover would spawn a burst of new instances.
    private var isRelaunchingIntoNewBundle = false
    /// Set by the app once the updater exists; nil in builds without
    /// auto-update wired in.
    weak var updateController: UpdateController?
    private var gracefulShutdown = false
    private var stoppedSince: Date?
    private var postRelaunchGraceUntil: Date?

    private lazy var daemonExePath: String =
        NativeBridge.daemonExePath(appBundlePath: Bundle.main.bundlePath)

    init() {
        terminateOtherInstances()
        registerAsLoginItem()

        let initError = NativeBridge.initialize()
        if let initError {
            unexpectedStopMessage = VText.t("apple.mac.core_init_failed", ["error": initError])
        }
        Task {
            // `ensureDaemonRunning` below restarts the daemon, so this first
            // read can land mid-restart and get no answer. Retry briefly so a
            // signed-in user isn't shown the sign-in form, and the server of
            // the last sign-in still prefills it (CLIENT-034).
            for _ in 0..<10 {
                if let status = await refreshSessionState() {
                    if let server = status.rememberedServer {
                        serverAddress = server
                        advancedExpanded = true
                    }
                    return
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
            }
        }
        // Ask for Screen Recording right away, before sign-in, so the first
        // screenshot after sign-in is never a failed one (issue #632).
        requestPermissionIfNeeded()

        // `ensure_daemon_running` below does a `launchctl kickstart -k`,
        // which force-restarts the daemon on *every* launch — not just
        // explicit relaunches — including right after the system's own
        // "Restart" button relaunches the app post permission-grant. Without
        // this grace window, a normal cold start that takes longer than
        // `stoppedTimeout` to come back up gets misreported as "stopped
        // unexpectedly" before it's had a chance to finish starting.
        postRelaunchGraceUntil = Date().addingTimeInterval(Self.postRelaunchGrace)

        Task {
            let error = await Task.detached(priority: .userInitiated) {
                [daemonExePath] () -> String? in
                NativeBridge.ensureDaemonRunning(daemonExePath: daemonExePath)
            }.value
            // Previously discarded entirely: if `launchctl bootstrap` fails
            // (e.g. leftover launchd state from a prior crash/kill), the app
            // would silently have no running daemon and only ever report a
            // generic "stopped unexpectedly" after the grace window expired,
            // with no indication of the actual cause.
            if let error {
                unexpectedStopMessage = VText.t("apple.mac.daemon_start_failed", ["error": error])
            }
        }

        startStatusTimerIfNeeded()
    }

    deinit {
        statusTimer?.invalidate()
    }

    // MARK: - Login / logout

    func login() {
        // Return can submit while a login is in flight, and a second login
        // would revoke the device the first one just registered.
        guard !isSigningIn else {
            return
        }
        guard !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            loginError = VText.t("apple.mac.email_required")
            return
        }
        guard !password.isEmpty else {
            loginError = VText.t("apple.mac.password_required")
            return
        }
        let server = CustomServer.server(fromInput: serverAddress)

        loginError = nil
        isSigningIn = true
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let pw = password
        let trimmedDeviceName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedDeviceName =
            trimmedDeviceName.isEmpty
            ? NativeBridge.defaultDeviceName()
            : trimmedDeviceName

        Task {
            let reply = await Task.detached(priority: .userInitiated) {
                NativeBridge.login(
                    email: trimmedEmail, password: pw, deviceName: resolvedDeviceName,
                    server: server)
            }.value
            // CLIENT-004: the core's sentence as it is, whatever went wrong.
            if let message = reply.errorMessage {
                isSigningIn = false
                loginError = message
                return
            }
            password = ""
            // The next sign-in starts open only for a custom server (CLIENT-034).
            if server == nil { advancedExpanded = false }
            await refreshSessionState()
            isSigningIn = false
        }
    }

    func logout() {
        isSigningOut = true
        Task {
            _ = await Task.detached(priority: .userInitiated) {
                NativeBridge.logout()
            }.value
            await refreshSessionState()
            isSigningOut = false
        }
    }

    /// Submits a bug report, invoking `completion` with `nil` on success or an
    /// error message on failure. Off-main like every other native call that
    /// touches the network/daemon.
    func submitBugReport(
        message: String,
        contactEmail: String?,
        includeLogs: Bool,
        completion: @escaping (String?) -> Void
    ) {
        Task {
            let error = await Task.detached(priority: .userInitiated) {
                NativeBridge.reportIssue(
                    message: message, contactEmail: contactEmail, includeLogs: includeLogs)
            }.value
            completion(error)
        }
    }

    /// The user paused monitoring (CORE-033). The pause is the core's, so it
    /// outlasts this app, the daemon and a reboot.
    var isPaused: Bool { coreStatus?.headline == .paused }

    /// Stop Monitoring and Quit, or Quit (CLIENT-011). Signed in and not
    /// paused, records the user stop first; if it can't be recorded, says why
    /// and does not quit, so monitoring keeps running, unless the daemon is
    /// not running at all, when it offers to quit anyway. Then, paused or
    /// not, unloads the agent and quits, so nothing runs from the app once it
    /// has quit. The stop is in the state file, so the next launch is paused.
    func stopMonitoringAndQuit() {
        let recordStop = loggedIn && !isPaused
        gracefulShutdown = true
        Task {
            if recordStop || NativeBridge.agentIsRegistered() {
                let error = await Task.detached(priority: .userInitiated) {
                    NativeBridge.stopDaemon(userInitiated: recordStop)
                }.value
                if recordStop, let error {
                    // Nothing to protect when no daemon is monitoring.
                    let daemonDown = await Task.detached(priority: .userInitiated) {
                        DaemonStatus(reply: NativeBridge.status()) == .stopped
                    }.value
                    guard showStopFailed(error, offerQuitAnyway: daemonDown) else {
                        gracefulShutdown = false
                        return
                    }
                }
            }
            NSApplication.shared.terminate(nil)
        }
    }

    /// Says why the stop failed. Returns true when the user chose Quit
    /// Anyway, offered only when `offerQuitAnyway` (CLIENT-011).
    private func showStopFailed(_ error: String, offerQuitAnyway: Bool) -> Bool {
        let alert = NSAlert()
        alert.messageText = VText.t("apple.mac.could_not_stop")
        if offerQuitAnyway {
            alert.informativeText =
                VText.t("apple.mac.not_running_nothing_monitored", ["error": error])
            alert.addButton(withTitle: VText.t("apple.mac.quit_anyway"))
            alert.addButton(withTitle: VText.t("apple.mac.cancel"))
        } else {
            alert.informativeText = VText.t("apple.mac.still_running", ["error": error])
            alert.addButton(withTitle: VText.t("apple.mac.ok"))
        }
        alert.alertStyle = .warning
        NSApp.activate(ignoringOtherApps: true)
        let response = alert.runModal()
        return offerQuitAnyway && response == .alertFirstButtonReturn
    }

    /// Resume Monitoring, without asking (CLIENT-011). A failure shows in the
    /// Paused area.
    func resumeMonitoring() {
        guard !isResuming else {
            return
        }
        isResuming = true
        resumeError = nil
        Task {
            let error = await Task.detached(priority: .userInitiated) {
                NativeBridge.requestUserStart()
            }.value
            isResuming = false
            if let error {
                resumeError = VText.t("apple.mac.could_not_resume", ["error": error])
                return
            }
            pollTick()
        }
    }

    /// How many seconds Test Screenshot counts down before it captures, so the
    /// user can bring up the screen they want captured (CLIENT-008).
    static let testScreenshotDelaySeconds = 10

    static func testScreenshotWaitingMessage(_ seconds: Int) -> String {
        return VText.t("apple.mac.test_screenshot_waiting", ["count": seconds])
    }

    /// After counting down `testScreenshotDelaySeconds`, forces a screenshot capture,
    /// bypassing the normal interval-due gate (still honors the
    /// locked/screensaver and fingerprint-dedup gates), then waits for the resulting batch to reach
    /// the server so the confirmation reflects what actually happened — a
    /// gated capture and an upload still in flight each say so. Shows a
    /// transient message that clears itself after a few seconds, rather than
    /// sticking around forever.
    func forceCapture() {
        guard loggedIn, !isForceCapturing else {
            return
        }
        isForceCapturing = true
        Task {
            for left in stride(from: Self.testScreenshotDelaySeconds, to: 0, by: -1) {
                forceCaptureMessage = Self.testScreenshotWaitingMessage(left)
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            forceCaptureMessage = VText.t("apple.mac.screenshot_uploading")
            let result = await Task.detached(priority: .userInitiated) {
                NativeBridge.forceCapture()
            }.value
            isForceCapturing = false
            let message: String
            switch result {
            case .finished(let text):
                message = text
            case .failed(let error):
                message = VText.t("apple.mac.test_screenshot_failed", ["error": error])
            }
            forceCaptureMessage = message
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            // Only clear if a later call hasn't already replaced this message.
            if forceCaptureMessage == message {
                forceCaptureMessage = nil
            }
        }
    }

    // MARK: - Permissions

    /// macOS shows its Screen Recording prompt at most once per app, ever, so
    /// this runs at launch rather than behind a button: a button would either
    /// do nothing (prompt already used) or spend the only prompt late. Once
    /// the prompt is used, `openScreenRecordingSettings` is the way forward.
    /// The request returns without waiting for the user's answer.
    private func requestPermissionIfNeeded() {
        needsScreenRecording = !NativeBridge.requestCapturePermission()
    }

    func openScreenRecordingSettings() {
        let url = URL(
            string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
        NSWorkspace.shared.open(url)
    }

    // MARK: - Status polling

    private func startStatusTimerIfNeeded() {
        guard statusTimer == nil else {
            return
        }
        statusTimer = Timer.scheduledTimer(withTimeInterval: Self.statusPollInterval, repeats: true)
        { [weak self] _ in
            Task { @MainActor in
                self?.pollTick()
            }
        }
    }

    /// Everything a poll tick needs, fetched off-main in one batch. The status
    /// request does a real blocking socket round-trip to the daemon (unlike
    /// iOS, which reads in-process state) — every native call that touches
    /// the socket must run off the main actor, or the UI freezes for however
    /// long the daemon takes to answer. This bit us before; don't regress it.
    private struct PolledSnapshot {
        let status: DaemonStatus
        /// The daemon's status, or the one saved on disk while it's stopped.
        let coreStatus: CoreServiceStatus?
        /// Nil when this tick skipped the check (CLIENT-025).
        let screenRecording: ScreenRecordingCheck?
    }

    private func pollTick() {
        guard !isPolling else {
            return
        }
        checkForReplacedBundle()
        isPolling = true
        // Each check spawns a process, so every tick only while the main
        // window can show it, and every 30 s otherwise for the menu bar.
        // Other windows (About, Sparkle, alerts) don't show the result.
        let windowVisible = NSApp.windows.contains {
            $0.isVisible && $0.identifier?.rawValue.hasPrefix(Self.mainWindowID) == true
        }
        let checkScreenRecording =
            windowVisible
            || lastScreenRecordingCheck.map {
                Date().timeIntervalSince($0) >= Self.hiddenScreenRecordingCheckInterval
            } ?? true
        if checkScreenRecording {
            lastScreenRecordingCheck = Date()
        }
        Task {
            let snapshot = await Task.detached(priority: .utility) {
                [daemonExePath] () -> PolledSnapshot in
                let screenRecording =
                    checkScreenRecording
                    ? NativeBridge.checkCapturePermissionNow(daemonExePath: daemonExePath)
                    : nil
                let reply = NativeBridge.status()
                let status = DaemonStatus(reply: reply)
                var coreStatus: CoreServiceStatus?
                if case .status(let saved) = reply {
                    coreStatus = saved
                }
                return PolledSnapshot(
                    status: status,
                    coreStatus: coreStatus,
                    screenRecording: screenRecording
                )
            }.value
            applyPolledSnapshot(snapshot)
            isPolling = false
        }
    }

    private func applyPolledSnapshot(_ snapshot: PolledSnapshot) {
        // A check that gave no answer (slow under load, or the daemon binary
        // missing mid-update) is not a denial, so keep what's shown.
        switch snapshot.screenRecording {
        case .granted: needsScreenRecording = false
        case .denied: needsScreenRecording = true
        case .failed(let cause): NSLog("%@", "Screen Recording check failed: \(cause)")
        case nil: break
        }
        // Only suppresses the "stopped unexpectedly" false-negative during a
        // relaunch/launch restart race — must NOT also suppress recognizing
        // a genuinely successful `.running` poll, or the UI is stuck showing
        // "Waiting for the first screenshot" for the whole grace window even when the daemon came
        // up within a second or two, as it normally does.
        let inGracePeriod =
            gracefulShutdown
            || (postRelaunchGraceUntil.map { Date() < $0 } ?? false)

        // While the daemon is stopped, its saved status still says who is
        // signed in, so the sign-in form doesn't show to a signed-in user.
        if snapshot.status == .stopped, let status = snapshot.coreStatus {
            applySession(status)
        }

        switch snapshot.status {
        case .unreachable:
            // Connected but slow to answer (e.g. flushing a batch after
            // wake) — the daemon is alive but busy. Never treat as gone.
            stoppedSince = nil
            return
        case .stopped:
            if inGracePeriod {
                stoppedSince = nil
                return
            }
            let since = stoppedSince ?? Date()
            stoppedSince = since
            if Date().timeIntervalSince(since) < Self.stoppedTimeout {
                return
            }
            daemonStatus = .stopped
            unexpectedStopMessage =
                VText.t("apple.mac.daemon_stopped_unexpectedly")
            return
        case .running:
            stoppedSince = nil
            daemonStatus = .running
            unexpectedStopMessage = nil
        }

        if let status = snapshot.coreStatus {
            applySession(status)
            pendingRequestCount = status.pendingRequestCount
            lastLoopAt =
                status.lastLoopAtMs.map(formatMillisTimestamp) ?? VText.t("apple.kit.value_none")
        }
    }

    /// Also keeps the core status, so the headline (CLIENT-006) follows the
    /// same read as the session.
    private func applySession(_ status: CoreServiceStatus) {
        coreStatus = status
        loggedIn = status.isAuthenticated
        deviceId = status.deviceId ?? VText.t("apple.kit.value_none")
        accountEmail = status.accountEmail
    }

    /// Reads the session from the core's status, which comes from the saved
    /// state when the daemon is not running (CORE-030). Returns that status,
    /// or nil when there was none to read.
    @discardableResult
    private func refreshSessionState() async -> CoreServiceStatus? {
        let reply = await Task.detached(priority: .userInitiated) {
            NativeBridge.status()
        }.value
        guard case .status(let status) = reply else {
            return nil
        }
        applySession(status)
        return status
    }

    // MARK: - Stale instances (issue #539)

    /// Dragging a new `Virtue.app` over a running one leaves the *old* app
    /// process alive, and opening the new one then yields two menu bar icons
    /// backed by two different app versions — both talking to one daemon.
    /// Newest launch wins: terminate any other running instance of this
    /// bundle id before doing anything else.
    ///
    /// This is only about duplicate *app* processes. The daemon is a
    /// LaunchAgent, singleton by construction, and is restarted a few lines
    /// later by `ensureDaemonRunning`.
    private func terminateOtherInstances() {
        let others = NSRunningApplication.runningApplications(
            withBundleIdentifier: Bundle.main.bundleIdentifier ?? ""
        ).filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }

        for other in others {
            // Not `forceTerminate`: a normal terminate lets the old instance
            // unwind cleanly. It has no unsaved state and no quit handler
            // that records a user stop, so this does not look like tampering
            // to the daemon.
            other.terminate()
        }
    }

    /// The other half of the drag-install problem: this process is now
    /// running code from a bundle that has been replaced on disk. Detect it
    /// by re-reading `VirtueBuildLabel` from the on-disk `Info.plist` (the
    /// in-memory `Bundle` copy is cached at launch and never changes) and
    /// relaunch into the new version, which will in turn kickstart the
    /// daemon onto the new binary.
    ///
    /// Requires two consecutive polls to agree before acting, so a bundle
    /// caught mid-copy can't trigger a relaunch into a half-written app.
    private func checkForReplacedBundle() {
        guard !isRelaunchingIntoNewBundle else {
            return
        }
        // Sparkle does its own quit-install-relaunch dance; racing it with a
        // second relaunch would be a mess.
        guard !isUpdateInProgress() else {
            pendingReplacedBundleLabel = nil
            return
        }

        let infoPlistURL = Bundle.main.bundleURL
            .appendingPathComponent("Contents")
            .appendingPathComponent("Info.plist")
        guard
            let onDisk = NSDictionary(contentsOf: infoPlistURL),
            let diskLabel = onDisk["VirtueBuildLabel"] as? String,
            !diskLabel.isEmpty,
            diskLabel != launchedBuildLabel
        else {
            pendingReplacedBundleLabel = nil
            return
        }

        guard pendingReplacedBundleLabel == diskLabel else {
            pendingReplacedBundleLabel = diskLabel
            return
        }

        relaunchSelf()
    }

    private func isUpdateInProgress() -> Bool {
        updateController?.isUpdateSessionInProgress ?? false
    }

    /// From the Stopped state (CLIENT-024), relaunch Virtue. The new instance
    /// kickstarts the daemon, so this restarts it too.
    func restartApp() {
        relaunchSelf()
    }

    /// Relaunch this app from its (new) bundle and exit. `open` is used
    /// rather than re-exec'ing so the replacement process is started by
    /// launchservices against the new bundle, not inherited from this one.
    private func relaunchSelf() {
        isRelaunchingIntoNewBundle = true
        let bundleURL = Bundle.main.bundleURL
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: bundleURL, configuration: configuration) {
            _, error in
            if let error {
                NSLog("%@", "Failed to relaunch after bundle replacement: \(error)")
                // Let a later poll try again rather than sitting on a stale
                // bundle forever.
                Task { @MainActor in
                    self.isRelaunchingIntoNewBundle = false
                }
                return
            }
            // The new instance's own `terminateOtherInstances()` would get
            // us anyway; exiting here just makes the handover immediate.
            Task { @MainActor in
                NSApp.terminate(nil)
            }
        }
    }

    /// Only the daemon is a `LaunchAgent` (`RunAtLoad`); the app itself (and
    /// therefore the tray icon) has no way to come back after a restart
    /// unless it's separately registered as a login item. `SMAppService`
    /// (macOS 13+) does this without us hand-managing a second LaunchAgent
    /// plist — register is idempotent, so it's safe to call on every launch.
    private func registerAsLoginItem() {
        defer { opensAtLogin = SMAppService.mainApp.status == .enabled }
        guard SMAppService.mainApp.status != .enabled else {
            return
        }
        do {
            try SMAppService.mainApp.register()
        } catch {
            print("Failed to register Virtue as a login item: \(error)")
        }
    }

    /// Local time plus a relative age (CLIENT-007) — "when did this last
    /// work?" is the question every timestamp on the status sheet is really
    /// answering.
    func formatStatusTimestamp(_ timestampMs: Int64?) -> String {
        StatusTimestamp.full(timestampMs)
    }

    /// Where this app's daemon writes its rolling log files — surfaced on the
    /// status sheet so a user can find them without knowing the convention.
    var logDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library")
            .appendingPathComponent("Logs")
    }

    private func formatMillisTimestamp(_ timestampMs: Int64) -> String {
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .medium
        return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(timestampMs) / 1000))
    }
}
