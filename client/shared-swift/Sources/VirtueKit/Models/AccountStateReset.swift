import Foundation

/// What iOS sign-out forgets about the account that was signed in (CLIENT-005).
/// The app and the Safari extension keep that state in App Group defaults and
/// in a saved frame file, outside the core's own sign-out.
public enum AccountStateReset {
    /// Removes `keys` from `defaults` and deletes the file at `frameFile`.
    /// Every other key is left as it is, and a file that is already gone is
    /// not an error.
    public static func clear(keys: [String], from defaults: UserDefaults, frameFile: URL?) {
        for key in keys {
            defaults.removeObject(forKey: key)
        }
        if let frameFile {
            try? FileManager.default.removeItem(at: frameFile)
        }
    }
}
