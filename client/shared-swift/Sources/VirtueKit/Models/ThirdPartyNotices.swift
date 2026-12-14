import Foundation

/// The third party notices file the build bundles into the app (CLIENT-038).
public enum ThirdPartyNotices {
    public static let resourceName = "THIRD_PARTY_NOTICES"
    public static let resourceExtension = "txt"

    /// Shown where the text would be when the build left the file out.
    public static let missingMessage =
        "The license notices are missing from this build. They are at https://github.com/virtue-initiative/virtue-initiative."

    /// The whole file from the app's resources, or nil when it isn't there.
    public static func load(bundle: Bundle = .main) -> String? {
        guard
            let url = bundle.url(forResource: resourceName, withExtension: resourceExtension),
            let text = try? String(contentsOf: url, encoding: .utf8),
            !text.isEmpty
        else { return nil }
        return text
    }
}
