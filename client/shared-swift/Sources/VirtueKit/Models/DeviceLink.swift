import Foundation

/// The link a sign-in waits on — `LinkStarted` in CORE-036. The app opens
/// `linkUrl` (or `signupUrl`), shows `userCode`, and asks again with
/// `deviceCode` until the user has approved it.
public struct DeviceLink {
    /// A secret: it signs this device in once the link is approved (CORE-036).
    /// It never goes in a log, a URL, the clipboard, saved UI state or a
    /// message, so `description` leaves it out.
    public let deviceCode: String
    public let userCode: String
    public let linkUrl: URL
    public let signupUrl: URL
    public let enterUrl: URL
    public let expiresAtMs: Int64
    public let pollIntervalSeconds: Int

    init?(_ fields: [String: Any]) {
        guard let deviceCode = fields["device_code"] as? String,
            let userCode = fields["user_code"] as? String,
            let linkUrl = (fields["link_url"] as? String).flatMap(URL.init(string:)),
            let signupUrl = (fields["signup_url"] as? String).flatMap(URL.init(string:)),
            let enterUrl = (fields["enter_url"] as? String).flatMap(URL.init(string:)),
            let expiresAtMs = (fields["expires_at_ms"] as? NSNumber)?.int64Value,
            let pollIntervalSeconds = (fields["poll_interval_seconds"] as? NSNumber)?.intValue
        else {
            return nil
        }
        self.deviceCode = deviceCode
        self.userCode = userCode
        self.linkUrl = linkUrl
        self.signupUrl = signupUrl
        self.enterUrl = enterUrl
        self.expiresAtMs = expiresAtMs
        self.pollIntervalSeconds = pollIntervalSeconds
    }

    /// The pause between asks. The server's own figure, but never a busy
    /// loop if it is zero.
    public var pollInterval: TimeInterval {
        TimeInterval(max(pollIntervalSeconds, 1))
    }

    /// `enterUrl` as it reads in a sentence, without the scheme.
    public var enterAddress: String {
        let text = enterUrl.absoluteString
        guard let scheme = enterUrl.scheme else { return text }
        return String(text.dropFirst(scheme.count + 3))
    }

    /// "Or enter this code at <address> on another device where you are
    /// signed in." (CLIENT-004)
    public var enterInstruction: String {
        "Or enter this code at \(enterAddress) on another device where you are signed in."
    }

    /// The code as a screen reader should say it, one character at a time,
    /// such as "W D J B dash M J H T" (CLIENT-004).
    public var spokenCode: String {
        userCode.map { $0 == "-" ? "dash" : String($0) }.joined(separator: " ")
    }
}

// Both leave `deviceCode` out, so a log line or a debugger cannot leak it.
extension DeviceLink: CustomStringConvertible, CustomDebugStringConvertible {
    public var description: String {
        "DeviceLink(userCode: \(userCode), expiresAtMs: \(expiresAtMs))"
    }
    public var debugDescription: String { description }
}

/// What to do after one `FinishLink` answer (CORE-036), or after the user
/// cancels. Plain data, so the rules can be tested without a window or a core.
public enum LinkPoll {
    public static let expiredMessage = "The sign-in code expired. Start again."

    public static let notApprovedMessage =
        "Not approved yet. Finish in your browser, then check again."

    public static let stoppedMessage =
        "When you have finished in your browser, select \"Check if approved\"."

    /// How long the app asks by itself, so that one left open does not keep
    /// calling the server.
    public static let autoAskSeconds: TimeInterval = 120

    public enum Decision: Equatable {
        /// Not signed in yet, or an error that may pass. `problem` is the
        /// error's message, or nil if the link is only waiting.
        case keepWaiting(problem: String?)
        /// The device is signed in. Refresh the status.
        case signedIn
        /// Stop asking and return to the signed-out view. `message` is shown
        /// below the buttons, or nil for none (Cancel).
        case end(message: String?)
    }

    /// `reply` is the answer to `FinishLink`, `nowMs` the time it came back
    /// and `cancelled` whether the user cancelled while it was in flight. A
    /// `LoggedIn` always counts, even after Cancel, because the device is
    /// signed in then.
    public static func decide(
        _ reply: CoreReply, nowMs: Int64, expiresAtMs: Int64, cancelled: Bool = false
    ) -> Decision {
        if case .loggedIn = reply { return .signedIn }
        if cancelled { return .end(message: nil) }
        switch reply.errorCode {
        case "link_pending":
            return .keepWaiting(problem: nil)
        case "link_expired":
            return .end(message: reply.errorMessage)
        default:
            if nowMs >= expiresAtMs { return .end(message: expiredMessage) }
            return .keepWaiting(problem: reply.errorMessage ?? CoreReply.failedMessage)
        }
    }
}
