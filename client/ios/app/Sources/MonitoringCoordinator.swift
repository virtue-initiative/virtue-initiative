import AuthenticationServices
import Combine
import Foundation
import StoreKit
import UIKit
import VirtueKit

/// What the app knows about Safari extension setup. The extension only runs
/// while Safari does, so the app never sees it live: these are the last facts
/// it reported through the app group, and they stay true until it reports
/// otherwise.
struct SafariSetupState: Equatable {
    /// Last message of any kind from the extension. Its existence proves the
    /// extension was turned on at some point.
    var lastMessageAt: Date?
    /// Last web page frame the extension captured.
    var lastFrameAt: Date?
    /// `nil` when Safari didn't let the extension check.
    var allSitesGranted: Bool?
    var privateAllowed: Bool?
    /// When the check page reported the extension off. Silence can't say
    /// that, since an extension that's off writes nothing.
    var reportedOffAt: Date?

    /// The newest fact wins: an "off" report outranks older messages, and
    /// any later message outranks the report.
    var extensionTurnedOn: Bool {
        guard let lastMessageAt else { return false }
        if let reportedOffAt, lastMessageAt < reportedOffAt { return false }
        return true
    }
    var reportedOff: Bool { reportedOffAt != nil && !extensionTurnedOn }
    var hasCaptured: Bool { lastFrameAt != nil }
}

/// "just now" under two minutes, then "5 minutes ago", "3 hours ago" and so
/// on. Second-by-second ages keep changing on screen, which is distracting.
func relativeTime(_ date: Date, now: Date = Date()) -> String {
    if now.timeIntervalSince(date) < 120 {
        return "just now"
    }
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .full
    return formatter.localizedString(for: date, relativeTo: now)
}

/// The Check extension button's progress. See `startExtensionCheck`.
enum ExtensionCheck: Equatable {
    /// Safari was opened at `startedAt`; `returned` once Virtue is back in the
    /// foreground without an answer.
    case waiting(startedAt: Date, returned: Bool)
    case passed
    /// The check page reported the extension off.
    case failed
}

/// The one status the main screen shows, first match wins (CLIENT-006).
enum MonitoringState: Equatable {
    case signedOut
    case paused
    /// Signed in, but the extension is not known to be on.
    case needsSetup
    /// Safari reports that All Websites or Private Browsing is not allowed.
    /// This can happen before anything has ever been captured.
    case needsPermission
    /// Capture failures reached the Capture Failed threshold (CORE-006).
    case needsAttention
    case active
    /// Set up, but no screenshot has been taken yet.
    case waiting
}

final class MonitoringCoordinator: ObservableObject {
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

    /// The latest progress or failure message, shown under Advanced in
    /// Status Details.
    @Published private(set) var statusMessage: String = "Not initialized"
    /// A failed Pause or Resume, shown on Home until the next attempt.
    @Published private(set) var actionError: String?
    /// A sign-in has started and is waiting for the link to come back, or
    /// for its approval (CLIENT-004).
    @Published private(set) var isSigningIn: Bool = false
    /// The link the user has to approve in the browser, while one waits.
    @Published private(set) var pendingLink: DeviceLink?
    /// What the last check found, shown under the code (CLIENT-004).
    @Published private(set) var linkNote: String?
    /// Whether `linkNote` is an error.
    @Published private(set) var linkNoteIsError = false
    @Published private(set) var isSigningOut: Bool = false
    @Published private(set) var loginError: String? = nil
    @Published private(set) var loggedIn: Bool = false
    @Published private(set) var deviceId: String = "<none>"
    @Published private(set) var monitoringEnabled: Bool = VirtueShared.defaultMonitoringEnabled
    @Published private(set) var monitoringState: MonitoringState = .signedOut
    @Published private(set) var safariSetup = SafariSetupState()
    @Published private(set) var extensionCheck: ExtensionCheck?
    @Published private(set) var pendingRequestCount: Int = 0
    @Published private(set) var currentApiBaseUrl: String = VirtueShared.defaultBaseApiUrl
    @Published private(set) var lastCoreLoop: String = "<none>"
    @Published private(set) var lastCoreScreenshotAttempt: String = "<none>"
    /// The full shared status payload (CORE-010) the Status Details sheet
    /// renders; the scalars above stay for the main screen's own bindings.
    @Published private(set) var coreStatus: CoreServiceStatus?

    @Published private(set) var safariCaptureHealth: String = "No Safari extension heartbeat yet"
    @Published private(set) var safariPermissionSummary: String = "Unknown"
    @Published private(set) var safariLastHeartbeat: String = "<none>"
    @Published private(set) var safariLastFrame: String = "<none>"
    @Published private(set) var safariLastPage: String = "<none>"
    @Published private(set) var safariLastPageHost: String?
    @Published private(set) var safariLastError: String = "<none>"
    @Published private(set) var safariDaemonStatus: String = "Not started yet"
    /// True while a "Capture Next Safari Page" request waits for the extension.
    @Published private(set) var forceCaptureRequested: Bool = false

    private var didBecomeActiveObserver: NSObjectProtocol?
    private var willEnterForegroundObserver: NSObjectProtocol?
    private var statusRefreshTimer: Timer?

    /// The link in `pendingLink` as the sign-in sees it. A new `linkID` per
    /// sign-in lets an answer that comes back after Cancel know it is late.
    private var linkID = UUID()
    /// The page opened first, which Open Browser Again reopens.
    private var linkPage: URL?
    /// What `StartLink` was given, which `FinishLink` must repeat.
    private var linkDeviceName = ""
    private var linkServer: String?
    private var linkAppTransactionID: String?
    private var isAskingAboutLink = false
    /// When to stop asking without the user (CORE-036).
    private var linkAutoAskUntil = Date.distantPast
    /// The last answer's error, or nil if it was not one.
    private var linkProblem: String?
    /// The user asked with Check if Approved and has had no answer yet.
    private var linkCheckedByUser = false
    private var linkTimer: Timer?
    /// Held until it closes, or iOS ends the sign-in page with it.
    private var webSession: ASWebAuthenticationSession?
    private let sessionPresenter = SessionPresenter()

    private var sharedDefaults: UserDefaults? {
        UserDefaults(suiteName: VirtueShared.appGroupID)
    }

    private let configDir: URL
    private let dataDir: URL
    /// Where the extension saves its latest frame, inside `virtue/`.
    private let safariFrameFile: URL

    init() {
        let root: URL = {
            if let groupRoot = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: VirtueShared.appGroupID
            ) {
                return groupRoot.appendingPathComponent("virtue", isDirectory: true)
            }
            let appSupport =
                FileManager.default.urls(
                    for: .applicationSupportDirectory,
                    in: .userDomainMask
                ).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
            return appSupport.appendingPathComponent("virtue", isDirectory: true)
        }()

        configDir = root.appendingPathComponent("config", isDirectory: true)
        dataDir = root.appendingPathComponent("data", isDirectory: true)
        safariFrameFile = root.appendingPathComponent("safari/latest-frame.png", isDirectory: false)

        monitoringEnabled = readMonitoringEnabledPreference(
            defaults: sharedDefaults ?? UserDefaults.standard)
        initializeCore()
        bindAppLifecycleState()
        refreshSessionState()
        refreshCoreStatus()
        if let server = coreStatus?.rememberedServer {
            serverAddress = server
            advancedExpanded = true
        }
        refreshSafariStatus()
        startStatusRefreshTimerIfNeeded()
    }

    deinit {
        if let didBecomeActiveObserver {
            NotificationCenter.default.removeObserver(didBecomeActiveObserver)
        }
        if let willEnterForegroundObserver {
            NotificationCenter.default.removeObserver(willEnterForegroundObserver)
        }
        stopStatusRefreshTimer()
        linkTimer?.invalidate()
    }

    /// Starts a device link and opens its page: `signup_url` for Create
    /// Account, `link_url` for Sign In (CLIENT-004).
    func signIn(createAccount: Bool) {
        // A second link would leave the first one's code showing for nothing.
        guard !isSigningIn else {
            return
        }
        let server = CustomServer.server(fromInput: serverAddress)

        statusMessage = "Signing in..."
        loginError = nil
        isSigningIn = true
        let trimmedDeviceName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedDeviceName =
            trimmedDeviceName.isEmpty ? UIDevice.current.name : trimmedDeviceName
        let configDirPath = configDir.path
        let dataDirPath = dataDir.path
        let details = platformDetails()
        let idAtStart = linkID

        Task { @MainActor in
            // Only the Virtue Initiative server gets Apple's RESCIND_CONSENT
            // notifications, so a self-hosted server has no use for the ID.
            var appTransactionID = ""
            if server == nil {
                appTransactionID = await Self.appTransactionID() ?? ""
            }
            let reply = await Task.detached(priority: .userInitiated) { () -> CoreReply in
                if let initError = NativeBridge.ensureInitialized(
                    configDir: configDirPath,
                    dataDir: dataDirPath,
                    platformDetails: details
                ) {
                    // Developer text from the core's setup: log it and show
                    // CORE-032's `failed` sentence instead (CLIENT-015).
                    NSLog("%@", "Virtue could not start the core: \(initError)")
                    return .error(code: "failed", message: CoreReply.failedMessage, details: nil)
                }
                return NativeBridge.startLink(deviceName: resolvedDeviceName, server: server)
            }.value
            // A cancelled sign-in went through meanwhile, so the device is
            // signed in and this link has nothing to do.
            guard linkID == idAtStart else {
                return
            }
            // CLIENT-004: the core's sentence as it is; its code and details
            // are in the log.
            guard case .linkStarted(let link) = reply else {
                isSigningIn = false
                let message = reply.errorMessage ?? CoreReply.failedMessage
                statusMessage = message
                loginError = message
                return
            }
            linkID = UUID()
            linkDeviceName = resolvedDeviceName
            linkServer = server
            linkAppTransactionID = appTransactionID.isEmpty ? nil : appTransactionID
            linkPage = createAccount ? link.signupUrl : link.linkUrl
            pendingLink = link
            statusMessage = "Waiting for sign-in approval"
            openLinkPage()
            linkAutoAskUntil = Date().addingTimeInterval(LinkPoll.autoAskSeconds)
            linkTimer = Timer.scheduledTimer(
                withTimeInterval: link.pollInterval, repeats: true
            ) { [weak self] _ in
                self?.askAboutLinkOrStop()
            }
        }
    }

    /// Opens the page in a web authentication session, which reuses a Safari
    /// sign-in (CLIENT-004). Its callback scheme is never used: the page does
    /// not redirect to the app, so the session only ever ends because the user
    /// closed it or we did. Neither cancels the sign-in, since the code may
    /// still be entered elsewhere.
    func openLinkPage() {
        guard let page = linkPage else {
            return
        }
        webSession?.cancel()
        let session = ASWebAuthenticationSession(
            url: page, callbackURLScheme: "virtueinitiative"
        ) { [weak self] _, _ in
            DispatchQueue.main.async { self?.webSession = nil }
        }
        session.presentationContextProvider = sessionPresenter
        session.prefersEphemeralWebBrowserSession = false
        webSession = session
        if !session.start() {
            webSession = nil
            UIApplication.shared.open(page)
        }
    }

    /// Cancel: stop asking, with no message. An answer already on its way
    /// that says the device signed in is still honored (`LinkPoll`).
    func cancelSignIn() {
        endLink()
        statusMessage = "Sign-in cancelled"
    }

    /// Check if Approved.
    func checkLink() {
        linkCheckedByUser = true
        askAboutLink()
    }

    /// Every poll interval: asks, or stops the timer once the app has asked
    /// by itself for long enough. The code stays on screen.
    private func askAboutLinkOrStop() {
        if Date() < linkAutoAskUntil {
            askAboutLink()
        } else {
            linkTimer?.invalidate()
            linkTimer = nil
            linkNote = linkProblem ?? LinkPoll.stoppedMessage
            linkNoteIsError = linkProblem != nil
        }
    }

    /// Asks the core whether the link was approved, one ask at a time, off
    /// the main actor because it reaches the network (CORE-015).
    private func askAboutLink() {
        guard let link = pendingLink, !isAskingAboutLink else {
            return
        }
        isAskingAboutLink = true
        let id = linkID
        let (deviceName, server, appTransactionID) = (
            linkDeviceName, linkServer, linkAppTransactionID
        )
        Task { @MainActor in
            let reply = await Task.detached(priority: .userInitiated) {
                NativeBridge.finishLink(
                    deviceCode: link.deviceCode, deviceName: deviceName, server: server,
                    appTransactionID: appTransactionID)
            }.value
            isAskingAboutLink = false
            let decision = LinkPoll.decide(
                reply, nowMs: Int64(Date().timeIntervalSince1970 * 1000),
                expiresAtMs: link.expiresAtMs, cancelled: id != linkID)
            switch decision {
            case .keepWaiting(let problem):
                linkProblem = problem
                if linkCheckedByUser {
                    linkNote = problem ?? LinkPoll.notApprovedMessage
                    linkNoteIsError = problem != nil
                    linkCheckedByUser = false
                }
            case .signedIn:
                // Even after Cancel: the device is signed in, so no link is
                // left to wait on.
                endLink()
                // The next sign-in starts open only for a custom server (CLIENT-034).
                if server == nil { advancedExpanded = false }
                // Another account's last page or pending capture must not
                // carry over into this sign-in (CLIENT-005).
                clearSafariAccountState()
                setMonitoringEnabled(true)
                refreshSessionState()
                refreshCoreStatus()
                refreshSafariStatus()
                statusMessage = "Signed in. Enable Virtue Safari extension in Safari settings."
            case .end(let message):
                if id == linkID {
                    endLink()
                    loginError = message
                    statusMessage = message ?? "Sign-in cancelled"
                }
            }
        }
    }

    /// Back to the signed-out view, which keeps what the user typed. Closes
    /// the web session ourselves, which is not an error.
    private func endLink() {
        linkTimer?.invalidate()
        linkTimer = nil
        linkID = UUID()
        linkPage = nil
        pendingLink = nil
        linkNote = nil
        linkNoteIsError = false
        linkProblem = nil
        linkCheckedByUser = false
        isSigningIn = false
        webSession?.cancel()
        webSession = nil
    }

    /// The App Store download this install came from, registered with the
    /// device so a parent withdrawing consent signs it out (API-072). Sent for
    /// every account, so it says nothing about the person's age.
    private static func appTransactionID() async -> String? {
        guard let result = try? await AppTransaction.shared,
            case .verified(let transaction) = result
        else {
            return nil
        }
        return transaction.appTransactionID
    }

    func logout() {
        setMonitoringEnabled(false)
        statusMessage = "Signing out..."

        isSigningOut = true
        let configDirPath = configDir.path
        let dataDirPath = dataDir.path
        let details = platformDetails()
        Task { @MainActor in
            let error = await Task.detached(priority: .userInitiated) {
                NativeBridge.ensureInitialized(
                    configDir: configDirPath, dataDir: dataDirPath, platformDetails: details)
                return NativeBridge.logout()
            }.value
            isSigningOut = false
            clearSafariAccountState()
            statusMessage = error.map { "Logout warning: \($0)" } ?? "Signed out"
            refreshSessionState()
            refreshCoreStatus()
            refreshSafariStatus()
        }
    }

    func toggleMonitoring() {
        guard !isSigningOut else { return }
        actionError = nil
        // Paused by the switch or by the core: a pause recorded in the core
        // lasts until resumed, whatever the switch says (CLIENT-032, CORE-033).
        let resuming = isPaused
        guard !resuming else {
            Task { @MainActor in
                let error = await Task.detached(priority: .userInitiated) {
                    NativeBridge.requestResumeMonitoring()
                }.value
                if let error {
                    statusMessage = "Resume request failed: \(error)"
                    actionError = "Could not resume monitoring. \(error)"
                    refreshCoreStatus()
                    refreshSafariStatus()
                    return
                }
                setMonitoringEnabled(true)
                refreshCoreStatus()
                refreshSafariStatus()
                statusMessage = "Monitoring resumed. Open Safari to restart capture."
            }
            return
        }

        Task { @MainActor in
            let error = await Task.detached(priority: .userInitiated) {
                NativeBridge.requestPauseMonitoring(source: "ios_pause_button")
            }.value
            if let error {
                statusMessage = "Pause request failed: \(error)"
                actionError = "Could not pause monitoring. \(error)"
                refreshCoreStatus()
                refreshSafariStatus()
                return
            }
            setMonitoringEnabled(false)
            refreshCoreStatus()
            refreshSafariStatus()
            statusMessage =
                "Monitoring paused. Safari capture will stop on the next extension heartbeat."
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
        Task { @MainActor in
            let error = await Task.detached(priority: .userInitiated) {
                NativeBridge.reportIssue(
                    message: message,
                    contactEmail: contactEmail,
                    includeLogs: includeLogs
                )
            }.value
            completion(error)
        }
    }

    /// Best-effort "iOS <version> (<model>)" string, e.g. `"iOS 17.5.1 (iPhone)"`,
    /// which Report an Issue sends (CORE-030).
    private func platformDetails() -> String {
        let device = UIDevice.current
        return "\(device.systemName) \(device.systemVersion) (\(device.model))"
    }

    private func initializeCore() {
        do {
            try FileManager.default.createDirectory(
                at: configDir, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        } catch {
            statusMessage = "Directory setup failed: \(error.localizedDescription)"
            return
        }

        let error = NativeBridge.ensureInitialized(
            configDir: configDir.path,
            dataDir: dataDir.path,
            platformDetails: platformDetails()
        )

        if let error {
            statusMessage = "Core initialization failed: \(error)"
        } else {
            statusMessage = "Core ready"
        }
    }

    private func refreshSessionState() {
        let status = NativeBridge.status()
        loggedIn = status?.isAuthenticated ?? false
        deviceId = status?.deviceId ?? "<none>"
        monitoringEnabled = readMonitoringEnabledPreference()
    }

    private func bindAppLifecycleState() {
        willEnterForegroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.handleAppForegroundEvent()
        }

        didBecomeActiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.handleAppForegroundEvent()
        }
    }

    private func handleAppForegroundEvent() {
        if case .waiting(let startedAt, false) = extensionCheck {
            extensionCheck = .waiting(startedAt: startedAt, returned: true)
        }
        refreshSessionState()
        refreshCoreStatus()
        refreshSafariStatus()
        startStatusRefreshTimerIfNeeded()
        // CLIENT-004: ask at once when the user comes back from the browser.
        askAboutLink()
    }

    private func startStatusRefreshTimerIfNeeded() {
        guard statusRefreshTimer == nil else {
            return
        }
        statusRefreshTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) {
            [weak self] _ in
            self?.refreshCoreStatus()
            self?.refreshSafariStatus()
        }
    }

    private func stopStatusRefreshTimer() {
        statusRefreshTimer?.invalidate()
        statusRefreshTimer = nil
    }

    private func refreshSafariStatus() {
        guard let defaults = sharedDefaults else {
            safariCaptureHealth = "App group unavailable"
            safariPermissionSummary = "Unavailable"
            safariLastHeartbeat = "<none>"
            safariLastFrame = "<none>"
            safariLastPage = "<none>"
            safariLastError = "<none>"
            safariDaemonStatus = "Unavailable"
            return
        }

        monitoringEnabled = readMonitoringEnabledPreference(defaults: defaults)
        safariLastPageHost = defaults.string(forKey: VirtueShared.safariLastURLKey)
            .flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines))?.host }
        forceCaptureRequested =
            defaults.object(forKey: VirtueShared.safariForceCaptureRequestedAtKey) != nil
        safariSetup = SafariSetupState(
            lastMessageAt: timestamp(
                forKey: VirtueShared.safariLastMessageAtKey, defaults: defaults
            )
            .map(Date.init(timeIntervalSince1970:)),
            lastFrameAt: timestamp(forKey: VirtueShared.safariLastFrameAtKey, defaults: defaults)
                .map(Date.init(timeIntervalSince1970:)),
            allSitesGranted: defaults.object(forKey: VirtueShared.safariAllSitesGrantedKey)
                as? Bool,
            privateAllowed: defaults.object(forKey: VirtueShared.safariPrivateAllowedKey) as? Bool,
            reportedOffAt: timestamp(
                forKey: VirtueShared.safariReportedOffAtKey, defaults: defaults
            )
            .map(Date.init(timeIntervalSince1970:))
        )
        resolveExtensionCheck()
        updateMonitoringState()

        if !monitoringEnabled {
            safariCaptureHealth = "Paused in Virtue"
            safariPermissionSummary = "Monitoring paused by user"
            safariLastHeartbeat = "<none>"
            safariLastFrame = "<none>"
            safariLastPage = "<none>"
            safariLastPageHost = nil
            safariLastError = "<none>"
            safariDaemonStatus = "Paused"
            return
        }

        let now = Date().timeIntervalSince1970
        let lastHeartbeatAt = timestamp(
            forKey: VirtueShared.safariLastMessageAtKey, defaults: defaults)
        let lastFrameAt = timestamp(forKey: VirtueShared.safariLastFrameAtKey, defaults: defaults)
        let captureStateCode =
            defaults.object(forKey: VirtueShared.safariCaptureStateCodeKey) != nil
            ? defaults.integer(forKey: VirtueShared.safariCaptureStateCodeKey)
            : VirtueShared.captureStateUnknown

        if let lastHeartbeatAt {
            let heartbeatAge = max(0, now - lastHeartbeatAt)
            safariLastHeartbeat =
                formatStatusTimestamp(Int64(lastHeartbeatAt * 1000))
            if heartbeatAge <= VirtueShared.safariHeartbeatStaleThresholdSeconds {
                safariCaptureHealth = "Active in Safari"
            } else {
                safariCaptureHealth = "Stale (open Safari to resume capture)"
            }
        } else {
            safariCaptureHealth = "No Safari extension heartbeat yet"
            safariLastHeartbeat = "<none>"
        }

        if let lastFrameAt {
            safariLastFrame =
                formatStatusTimestamp(Int64(lastFrameAt * 1000))
        } else {
            safariLastFrame = "<none>"
        }

        let pageTitle = defaults.string(forKey: VirtueShared.safariLastTitleKey)?
            .trimmingCharacters(
                in: .whitespacesAndNewlines
            )
        let pageURL = defaults.string(forKey: VirtueShared.safariLastURLKey)?.trimmingCharacters(
            in: .whitespacesAndNewlines
        )

        if let pageTitle, !pageTitle.isEmpty, let pageURL, !pageURL.isEmpty {
            safariLastPage = "\(pageTitle) — \(pageURL)"
        } else if let pageURL, !pageURL.isEmpty {
            safariLastPage = pageURL
        } else {
            safariLastPage = "<none>"
        }

        let lastError = defaults.string(forKey: VirtueShared.safariLastErrorKey)?
            .trimmingCharacters(
                in: .whitespacesAndNewlines
            )
        safariLastError = (lastError?.isEmpty == false) ? lastError! : "<none>"
        safariPermissionSummary = deriveSafariPermissionSummary(
            captureStateCode: captureStateCode,
            lastError: lastError,
            hasRecentHeartbeat: lastHeartbeatAt != nil
        )

        if defaults.object(forKey: VirtueShared.safariDaemonRunningKey) == nil {
            safariDaemonStatus = "Not started yet"
        } else {
            let running = defaults.bool(forKey: VirtueShared.safariDaemonRunningKey)
            if running {
                safariDaemonStatus = "Running in Safari extension"
            } else if let daemonError = defaults.string(
                forKey: VirtueShared.safariDaemonLastErrorKey), !daemonError.isEmpty
            {
                safariDaemonStatus = "Stopped with error: \(daemonError)"
            } else {
                safariDaemonStatus = "Stopped"
            }
        }
    }

    private func refreshCoreStatus() {
        let serviceStatus = loadCoreStatus()

        pendingRequestCount = serviceStatus?.pendingRequestCount ?? 0
        lastCoreLoop = formatStatusTimestamp(serviceStatus?.lastLoopAtMs)
        lastCoreScreenshotAttempt = formatStatusTimestamp(serviceStatus?.lastScreenshotAttemptAtMs)
        coreStatus = serviceStatus
        if let apiBaseUrl = serviceStatus?.apiBaseUrl, !apiBaseUrl.isEmpty {
            currentApiBaseUrl = apiBaseUrl
        }

        updateMonitoringState()
    }

    /// Paused when the switch is off or the core reports a stop
    /// (CLIENT-032). Opening the app never resumes.
    var isPaused: Bool { !monitoringEnabled || coreStatus?.headline == .paused }

    /// Deliberately ignores `is_running` and heartbeat freshness: the app's
    /// own daemon is almost never running, and Safari is never in the
    /// foreground while this screen is, so both read as "stopped" every time
    /// someone looks. Setup facts persist, so they give the same answer
    /// whenever the app is opened.
    ///
    /// The core picks every row but the setup ones (CORE-010), which come
    /// after signed out and paused (CLIENT-006).
    private func updateMonitoringState() {
        let setup = safariSetup
        let headline = coreStatus?.headline ?? .signedOut
        if headline == .signedOut {
            monitoringState = .signedOut
        } else if isPaused {
            monitoringState = .paused
        } else if !setup.extensionTurnedOn {
            monitoringState = .needsSetup
        } else if setup.allSitesGranted == false || setup.privateAllowed == false {
            monitoringState = .needsPermission
        } else {
            switch headline {
            case .needsAttention: monitoringState = .needsAttention
            case .active: monitoringState = .active
            case .signedOut, .paused, .waiting: monitoringState = .waiting
            }
        }
    }

    /// Opens the check page in Safari. iOS offers no way to ask whether the
    /// extension is on, so the page finds out and reports back through its
    /// Back to Virtue link (`handleOpenURL`). A message from the extension
    /// after `startedAt` also counts as on.
    func startExtensionCheck() -> URL {
        extensionCheck = .waiting(startedAt: Date(), returned: false)
        return safariURL(for: VirtueSetupLinks.checkPage)
    }

    private func resolveExtensionCheck() {
        if extensionCheck == .failed, !safariSetup.reportedOff {
            // The extension has spoken since; the old report no longer applies.
            extensionCheck = nil
        }
        guard case .waiting(let startedAt, _) = extensionCheck else { return }
        if let lastMessageAt = safariSetup.lastMessageAt, lastMessageAt >= startedAt {
            extensionCheck = .passed
        }
    }

    /// `virtueinitiative://check-extension?extension=on&all_sites=1&private=0`
    /// from the check page's Back to Virtue button. Settings the page couldn't
    /// read are left out and keep their last known values. Anyone can open
    /// this link, but a false report only changes what this screen shows;
    /// partners see what reaches the server.
    func handleOpenURL(_ url: URL) {
        guard url.scheme == "virtueinitiative", url.host == "check-extension",
            let defaults = sharedDefaults
        else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func flag(_ name: String) -> Bool? {
            switch query.first(where: { $0.name == name })?.value {
            case "1": return true
            case "0": return false
            default: return nil
            }
        }
        let now = Date().timeIntervalSince1970
        switch query.first(where: { $0.name == "extension" })?.value {
        case "on":
            defaults.set(now, forKey: VirtueShared.safariLastMessageAtKey)
            defaults.removeObject(forKey: VirtueShared.safariReportedOffAtKey)
            if let allSites = flag("all_sites") {
                defaults.set(allSites, forKey: VirtueShared.safariAllSitesGrantedKey)
            }
            if let privateAllowed = flag("private") {
                defaults.set(privateAllowed, forKey: VirtueShared.safariPrivateAllowedKey)
            }
            extensionCheck = .passed
        case "off":
            defaults.set(now, forKey: VirtueShared.safariReportedOffAtKey)
            extensionCheck = .failed
        default:
            // Tapped before the page finished; nothing to record.
            break
        }
        refreshSafariStatus()
    }

    /// Opens a page in Safari specifically (not the default browser), since
    /// only Safari runs the extension. `x-safari-https` needs iOS 17.
    func safariURL(for url: URL) -> URL {
        guard #available(iOS 17.0, *),
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme == "https"
        else {
            // There is no x-safari-http; plain http goes to the default browser.
            return url
        }
        components.scheme = "x-safari-https"
        return components.url ?? url
    }

    /// Asks the Safari extension to take a screenshot of the next page it
    /// sees and upload it right away (CORE-021), instead of waiting for the
    /// next scheduled capture and batch window. The app can't do this
    /// itself: only the extension ever has a Safari frame to capture.
    func requestForceCapture() {
        sharedDefaults?.set(
            Date().timeIntervalSince1970,
            forKey: VirtueShared.safariForceCaptureRequestedAtKey
        )
        forceCaptureRequested = true
    }

    /// Forgets the signed-out account's Safari capture state (CLIENT-005), so
    /// the next sign-in does not show its last page or fire its pending
    /// request. The permission facts stay: they belong to the device.
    private func clearSafariAccountState() {
        // The extension keeps a frame in memory for at most
        // `safariFrameFreshnessThresholdSeconds`, and drops it at its next
        // message now that monitoring is off.
        if let defaults = sharedDefaults {
            AccountStateReset.clear(
                keys: VirtueShared.safariAccountStateKeys,
                from: defaults,
                frameFile: safariFrameFile
            )
        }
        forceCaptureRequested = false
    }

    private func setMonitoringEnabled(_ enabled: Bool) {
        monitoringEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: VirtueShared.monitoringEnabledKey)
        sharedDefaults?.set(enabled, forKey: VirtueShared.monitoringEnabledKey)
        if enabled {
            UserDefaults.standard.set(false, forKey: VirtueShared.safariPauseStopIssuedKey)
            sharedDefaults?.set(false, forKey: VirtueShared.safariPauseStopIssuedKey)
        }
    }

    private func readMonitoringEnabledPreference(defaults: UserDefaults? = nil) -> Bool {
        let defaults = defaults ?? sharedDefaults ?? UserDefaults.standard
        if defaults.object(forKey: VirtueShared.monitoringEnabledKey) == nil {
            defaults.set(
                VirtueShared.defaultMonitoringEnabled,
                forKey: VirtueShared.monitoringEnabledKey
            )
            return VirtueShared.defaultMonitoringEnabled
        }
        return defaults.bool(forKey: VirtueShared.monitoringEnabledKey)
    }

    private func loadCoreStatus() -> CoreServiceStatus? {
        NativeBridge.status()
    }

    private func timestamp(forKey key: String, defaults: UserDefaults) -> TimeInterval? {
        guard defaults.object(forKey: key) != nil else {
            return nil
        }
        return defaults.double(forKey: key)
    }

    /// Local time plus a relative age, for the status sheet's timestamps —
    /// "when did this last work?" is what those rows are really answering.
    func formatStatusTimestamp(_ timestampMs: Int64?) -> String {
        StatusTimestamp.full(timestampMs)
    }

    private func deriveSafariPermissionSummary(
        captureStateCode: Int,
        lastError: String?,
        hasRecentHeartbeat: Bool
    ) -> String {
        switch captureStateCode {
        case VirtueShared.captureStateReady:
            return "Ready in Safari"
        case VirtueShared.captureStatePermissionMissing:
            if let lastError, !lastError.isEmpty {
                return "Access missing: \(lastError)"
            }
            return "Safari extension access is missing"
        case VirtueShared.captureStateSessionUnavailable:
            return hasRecentHeartbeat
                ? "Safari extension reachable, but capture is unavailable for the current page"
                : "Open Safari to refresh extension state"
        case VirtueShared.captureStateFailed:
            if let lastError, !lastError.isEmpty {
                return "Safari capture failed: \(lastError)"
            }
            return "Safari capture failed"
        default:
            return hasRecentHeartbeat
                ? "Waiting for a capturable Safari page"
                : "Extension state unknown until Safari sends a heartbeat"
        }
    }
}

/// Where the web authentication session shows its sheet: the app's key window.
private final class SessionPresenter: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        let window = scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first
        return window ?? ASPresentationAnchor()
    }
}
