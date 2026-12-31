import Foundation

/// How Status Details writes a timestamp (CLIENT-007): local time, then a
/// relative age in parentheses. The age wording is the same on every
/// platform.
public enum StatusTimestamp {
    /// `Ns ago`, `Nm ago`, `Nh Mm ago` or `Nd Nh ago`, rounded down, without
    /// a second unit of zero, or `in the future`.
    public static func age(ofMs timestampMs: Int64, nowMs: Int64) -> String {
        let deltaMs = nowMs - timestampMs
        guard deltaMs >= 0 else { return VText.t("apple.kit.age_future") }
        let secs = deltaMs / 1000
        switch secs {
        case ..<60: return VText.t("apple.kit.age_seconds", ["seconds": secs])
        case ..<3600: return VText.t("apple.kit.age_minutes", ["minutes": secs / 60])
        case ..<86_400:
            let hours = secs / 3600
            let minutes = secs % 3600 / 60
            return minutes == 0
                ? VText.t("apple.kit.age_hours", ["hours": hours])
                : VText.t("apple.kit.age_hours_minutes", ["hours": hours, "minutes": minutes])
        default:
            let days = secs / 86_400
            let hours = secs % 86_400 / 3600
            return hours == 0
                ? VText.t("apple.kit.age_days", ["days": days])
                : VText.t("apple.kit.age_days_hours", ["days": days, "hours": hours])
        }
    }

    /// `2026-11-11 19:32:05 (5m ago)`, or `<none>` for an absent value.
    public static func full(_ timestampMs: Int64?, now: Date = Date()) -> String {
        guard let timestampMs else { return VText.t("apple.kit.value_none") }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return "\(formatter.string(from: date(timestampMs))) (\(age(timestampMs, now)))"
    }

    /// For a summary row: `7:32 PM (5m ago)`, with the date in front when it
    /// isn't today.
    public static func short(_ timestampMs: Int64, now: Date = Date()) -> String {
        let date = date(timestampMs)
        let formatter = DateFormatter()
        formatter.dateStyle = Calendar.current.isDate(date, inSameDayAs: now) ? .none : .medium
        formatter.timeStyle = .short
        return "\(formatter.string(from: date)) (\(age(timestampMs, now)))"
    }

    private static func date(_ timestampMs: Int64) -> Date {
        Date(timeIntervalSince1970: TimeInterval(timestampMs) / 1000)
    }

    private static func age(_ timestampMs: Int64, _ now: Date) -> String {
        age(ofMs: timestampMs, nowMs: Int64((now.timeIntervalSince1970 * 1000).rounded(.down)))
    }
}
