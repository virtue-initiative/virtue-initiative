import Foundation

/// CORE-030 requests, as the JSON the core decodes: a bare name for a request
/// without fields, and `{"Name": {fields}}` otherwise. An absent optional
/// field is left out.
public enum CoreRequest {
    public static let status = "\"Status\""
    public static let logout = "\"Logout\""
    public static let noteUserStart = "\"NoteUserStart\""
    public static let forceCapture = "\"ForceCapture\""

    /// Starts a device link (CORE-036). `server` is a self-hosted server
    /// address, or nil for the default one (CLIENT-034).
    public static func startLink(deviceName: String, server: String?) -> String {
        named("StartLink", LinkFields(deviceName: deviceName, server: server))
    }

    /// Asks whether the link was approved (CORE-036), with the same
    /// `deviceName` and `server` as `startLink`. `appTransactionID` is the App
    /// Store app transaction ID, which only the iOS app has (CORE-008). Nil
    /// leaves it out. `deviceCode` is a secret: keep the result out of logs.
    public static func finishLink(
        deviceCode: String, deviceName: String, server: String?, appTransactionID: String? = nil
    ) -> String {
        named(
            "FinishLink",
            LinkFields(
                deviceCode: deviceCode, deviceName: deviceName, server: server,
                appTransactionID: appTransactionID))
    }

    public static func noteUserStop(source: String) -> String {
        named("NoteUserStop", ["source": source])
    }

    /// A nil or blank `contactEmail` is left out.
    public static func reportIssue(message: String, contactEmail: String?, includeLogs: Bool)
        -> String
    {
        let email = contactEmail?.trimmingCharacters(in: .whitespacesAndNewlines)
        return named(
            "ReportIssue",
            ReportIssueFields(
                message: message,
                contactEmail: email?.isEmpty == false ? email : nil,
                includeLogs: includeLogs))
    }

    private struct LinkFields: Encodable {
        var deviceCode: String? = nil
        let deviceName: String
        let server: String?
        var appTransactionID: String? = nil

        enum CodingKeys: String, CodingKey {
            case server
            case deviceCode = "device_code"
            case deviceName = "device_name"
            case appTransactionID = "app_transaction_id"
        }
    }

    private struct ReportIssueFields: Encodable {
        let message: String
        let contactEmail: String?
        let includeLogs: Bool

        enum CodingKeys: String, CodingKey {
            case message
            case contactEmail = "contact_email"
            case includeLogs = "include_logs"
        }
    }

    private static func named<Fields: Encodable>(_ name: String, _ fields: Fields) -> String {
        // Encoding these plain strings and flags cannot fail.
        let data = (try? JSONEncoder().encode([name: fields])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}

/// A CORE-030 reply.
public enum CoreReply {
    case loggedIn(deviceId: String)
    case ack
    case linkStarted(DeviceLink)
    case status(CoreServiceStatus)
    /// `outcome` is `uploaded`, `not_captured`, `paused` or `pending`;
    /// `message` is the wording to show (CLIENT-008).
    case captured(outcome: String, message: String)
    /// A failure (CORE-032). `code` is for branching on, such as
    /// `not_running` or a server's `invalid_credentials`; `message` is a
    /// sentence to show as it is; `details` is for the log, never the screen
    /// (CLIENT-015).
    case error(code: String, message: String, details: String?)

    /// CORE-032's message for the `failed` code, for a reply the app cannot
    /// read or one with no message (CLIENT-015).
    public static let failedMessage =
        "Something went wrong in Virtue. Try again, and report an issue if it keeps happening."

    /// The message of an `Error` reply, to show as it is, or nil for any
    /// other.
    public var errorMessage: String? {
        if case .error(_, let message, _) = self {
            return message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? Self.failedMessage : message
        }
        return nil
    }

    /// The code of an `Error` reply, or nil for any other.
    public var errorCode: String? {
        if case .error(let code, _, _) = self {
            return code
        }
        return nil
    }

    /// The details of an `Error` reply, for the log only, or nil.
    public var errorDetails: String? {
        if case .error(_, _, let details) = self {
            return details
        }
        return nil
    }

    /// Reads a reply. Anything that is not one, such as nothing at all,
    /// reads as an error reply, so a caller has one case to handle.
    public static func decode(fromJson json: String?) -> CoreReply {
        guard let data = json?.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
        else {
            return failed("the native layer returned no reply")
        }
        if let kind = value as? String {
            return kind == "Ack" ? .ack : unknown(kind)
        }
        guard let object = value as? [String: Any], object.count == 1, let entry = object.first,
            let fields = entry.value as? [String: Any]
        else {
            return unknown(String(describing: value))
        }
        let kind = entry.key
        switch kind {
        case "LoggedIn":
            return .loggedIn(deviceId: fields["device_id"] as? String ?? "")
        case "LinkStarted":
            guard let link = fields["link"] as? [String: Any], let decoded = DeviceLink(link)
            else {
                return unknown(kind)
            }
            return .linkStarted(decoded)
        case "Status":
            guard let status = fields["status"],
                let statusData = try? JSONSerialization.data(withJSONObject: status),
                let decoded = try? JSONDecoder().decode(CoreServiceStatus.self, from: statusData)
            else {
                return unknown(kind)
            }
            return .status(decoded)
        case "Captured":
            return .captured(
                outcome: fields["outcome"] as? String ?? "",
                message: fields["message"] as? String ?? "")
        case "Error":
            return .error(
                code: fields["code"] as? String ?? "failed",
                message: fields["message"] as? String ?? "",
                details: fields["details"] as? String)
        default:
            return unknown(kind)
        }
    }

    private static func unknown(_ kind: String) -> CoreReply {
        failed("unexpected reply from the core: \(kind)")
    }

    private static func failed(_ details: String) -> CoreReply {
        .error(code: "failed", message: failedMessage, details: details)
    }
}
