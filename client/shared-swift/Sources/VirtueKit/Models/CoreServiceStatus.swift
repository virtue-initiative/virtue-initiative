import Foundation

/// One entry in the daemon's recent-errors ring — `virtue_core::StatusError`.
public struct CoreStatusError: Decodable {
    public let atMs: Int64
    public let context: String
    public let message: String

    private enum CodingKeys: String, CodingKey {
        case atMs = "at_ms"
        case context
        case message
    }
}

/// Why the most recent capture attempt produced no screenshot —
/// `virtue_core::StatusSkipReason`. `unknown` covers a value written by a
/// newer core than this app was built against.
public enum CoreSkipReason: String, Decodable {
    case staticScreen = "static_screen"
    case lockedOrScreensaver = "locked_or_screensaver"
    case captureFailed = "capture_failed"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CoreSkipReason(rawValue: raw) ?? .unknown
    }

    public var label: String {
        switch self {
        case .staticScreen: return "Screen unchanged since the last upload"
        case .lockedOrScreensaver: return "Screen locked or screensaver active"
        case .captureFailed: return "Capture failed"
        case .unknown: return "Unknown"
        }
    }
}

/// How prominently an announcement is shown — `virtue_core::AnnouncementLevel`
/// (CLIENT-033). A level from a newer core reads as `info`.
public enum CoreAnnouncementLevel: String, Decodable {
    case info
    case warning
    case urgent

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CoreAnnouncementLevel(rawValue: raw) ?? .info
    }
}

/// A message for the person using this device — `virtue_core::DeviceAnnouncement`
/// (API-068).
public struct CoreAnnouncement: Decodable, Equatable {
    public let message: String
    public let url: String?
    public let level: CoreAnnouncementLevel

    public init(message: String, url: String?, level: CoreAnnouncementLevel) {
        self.message = message
        self.url = url
        self.level = level
    }
}

/// The core's part of the CLIENT-006 headline — `virtue_core::StatusHeadline`
/// (CORE-010). Each app maps it to its own words and puts its own setup and
/// stopped rows around it.
public enum CoreHeadline: String, Decodable {
    case signedOut = "signed_out"
    case paused
    case needsAttention = "needs_attention"
    case active
    case waiting
}

/// Mirrors `virtue_core::ServiceStatus`, the status in the core's `Status`
/// reply (CORE-030) on both platforms. This is the shared
/// status-page contract — see `client/core/SPEC.md` CORE-010.
///
/// Every field added after the original five is optional here, so an app
/// talking to an older core still decodes, except `headline`: the app and
/// core ship together.
public struct CoreServiceStatus: Decodable {
    public let isAuthenticated: Bool
    public let isRunning: Bool
    public let accountEmail: String?
    /// The account's email has not been confirmed (CORE-010). Absent
    /// otherwise.
    public let emailUnconfirmed: Bool?
    public let deviceId: String?
    public let deviceName: String?
    public let partnerCount: Int?
    public let pendingBatchCount: Int?
    public let pendingRequestCount: Int
    public let lastLoopAtMs: Int64?
    public let lastScreenshotAttemptAtMs: Int64?
    public let lastScreenshotAtMs: Int64?
    public let lastSkipReason: CoreSkipReason?
    public let lastBatchAtMs: Int64?
    /// The headline row the core picked (CLIENT-006).
    public let headline: CoreHeadline
    public let recentErrors: [CoreStatusError]?
    public let apiBaseUrl: String?
    /// The self-hosted server's web app, when the device is signed in to one
    /// that named it (CORE-028).
    public let webAppUrl: String?
    /// The server of the last sign-in, kept across sign-out to offer at the
    /// next one. Nil for the default server (CLIENT-034).
    public let rememberedServer: String?
    public let captureIntervalSeconds: Int64?
    public let batchWindowSeconds: Int64?
    public let announcement: CoreAnnouncement?
    /// The user paused monitoring (CORE-033), and since when.
    public let monitoringStopped: Bool?
    public let monitoringStoppedAtMs: Int64?
    /// The version of the requests and replies the core speaks (CORE-030),
    /// nil from a core older than that.
    public let protocolVersion: Int?

    private enum CodingKeys: String, CodingKey {
        case isAuthenticated = "is_authenticated"
        case isRunning = "is_running"
        case accountEmail = "account_email"
        case emailUnconfirmed = "email_unconfirmed"
        case deviceId = "device_id"
        case deviceName = "device_name"
        case partnerCount = "partner_count"
        case pendingBatchCount = "pending_batch_count"
        case pendingRequestCount = "pending_request_count"
        case lastLoopAtMs = "last_loop_at_ms"
        case lastScreenshotAttemptAtMs = "last_screenshot_attempt_at_ms"
        case lastScreenshotAtMs = "last_screenshot_at_ms"
        case lastSkipReason = "last_skip_reason"
        case lastBatchAtMs = "last_batch_at_ms"
        case headline
        case recentErrors = "recent_errors"
        case apiBaseUrl = "api_base_url"
        case webAppUrl = "web_app_url"
        case rememberedServer = "remembered_server"
        case captureIntervalSeconds = "capture_interval_seconds"
        case batchWindowSeconds = "batch_window_seconds"
        case announcement
        case monitoringStopped = "monitoring_stopped"
        case monitoringStoppedAtMs = "monitoring_stopped_at_ms"
        case protocolVersion = "protocol_version"
    }

    /// CLIENT-040: the reminder to confirm the email, shown like a
    /// warning announcement that links to the web app's Settings page. Nil
    /// unless signed in with an unconfirmed email.
    public var emailReminder: CoreAnnouncement? {
        guard isAuthenticated, emailUnconfirmed == true, let email = accountEmail else {
            return nil
        }
        return CoreAnnouncement(
            message: "Confirm your email. Open the link we sent to \(email).",
            url: WebAppLink.url("/settings", status: self).absoluteString, level: .warning)
    }

    public static func decode(fromJson json: String) -> CoreServiceStatus? {
        guard let data = json.data(using: .utf8), !data.isEmpty else {
            return nil
        }
        return try? JSONDecoder().decode(CoreServiceStatus.self, from: data)
    }
}

/// The sign-in form's "Custom server URL" box (CLIENT-034).
public enum CustomServer {
    /// The server the box names, or nil, the build's default, when it is blank.
    public static func server(fromInput input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// Links into the web app (CLIENT-034): the default server's, or the web app
/// a self-hosted server named.
public enum WebAppLink {
    public static let defaultBase = "https://app.virtueinitiative.org"

    /// `path` (e.g. "/partners") on the web app for `status`.
    public static func url(_ path: String, status: CoreServiceStatus?) -> URL {
        url(path, webAppUrl: status?.webAppUrl)
    }

    public static func url(_ path: String, webAppUrl: String?) -> URL {
        let base = webAppUrl.flatMap { $0.isEmpty ? nil : $0 } ?? defaultBase
        return URL(string: base + path) ?? URL(string: defaultBase + path)!
    }
}
