import Foundation

/// CORE-030 requests, as the JSON the core decodes: a bare name for a request
/// without fields, and `{"Name": {fields}}` otherwise. An absent optional
/// field is left out.
public enum CoreRequest {
    public static let status = "\"Status\""
    public static let logout = "\"Logout\""
    public static let noteUserStart = "\"NoteUserStart\""
    public static let forceCapture = "\"ForceCapture\""

    /// `server` is a self-hosted server address, or nil for the default one
    /// (CLIENT-034).
    public static func login(email: String, password: String, deviceName: String, server: String?)
        -> String
    {
        named(
            "Login",
            LoginFields(email: email, password: password, deviceName: deviceName, server: server))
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

    private struct LoginFields: Encodable {
        let email: String
        let password: String
        let deviceName: String
        let server: String?

        enum CodingKeys: String, CodingKey {
            case email, password, server
            case deviceName = "device_name"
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
    case status(CoreServiceStatus)
    /// `outcome` is `uploaded`, `not_captured` or `pending`; `message` is the
    /// wording to show (CLIENT-008).
    case captured(outcome: String, message: String)
    /// `code` is for programs (`unknown_request`, `invalid_request`,
    /// `not_running`, `failed`); `message` is for a person.
    case error(code: String, message: String)

    /// The message of an `Error` reply, or nil for any other.
    public var errorMessage: String? {
        if case .error(_, let message) = self {
            return message.isEmpty ? "request failed" : message
        }
        return nil
    }

    /// Reads a reply. Anything that is not one, such as nothing at all,
    /// reads as an error reply, so a caller has one case to handle.
    public static func decode(fromJson json: String?) -> CoreReply {
        guard let data = json?.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
        else {
            return .error(code: "failed", message: "the native layer returned no reply")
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
                message: fields["message"] as? String ?? "")
        default:
            return unknown(kind)
        }
    }

    private static func unknown(_ kind: String) -> CoreReply {
        .error(code: "failed", message: "unexpected reply from the core: \(kind)")
    }
}
