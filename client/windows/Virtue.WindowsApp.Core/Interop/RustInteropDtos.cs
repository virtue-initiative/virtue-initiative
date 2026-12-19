namespace Virtue.WindowsApp.Core.Interop;

public sealed record SessionStatusPayload(
    bool LoggedIn,
    string? DeviceId,
    string? Email,
    string BuildLabel,
    string? RememberedServer = null);

/// <summary>
/// A sign-in waiting for the user's approval in a browser (CORE-036).
/// <c>DeviceCode</c> finishes it, so it is never shown or logged.
/// </summary>
public sealed record DeviceLinkPayload(
    string DeviceCode,
    string UserCode,
    string LinkUrl,
    string SignupUrl,
    string EnterUrl,
    long ExpiresAtMs,
    int PollIntervalSeconds)
{
    public override string ToString() => $"DeviceLink {UserCode}";
}

public sealed record StatusErrorPayload(
    long AtMs,
    string Context,
    string Message);

/// <summary>
/// A message for the person using this device (client/SPEC.md CLIENT-033).
/// <c>Level</c> is <c>info</c>, <c>warning</c> or <c>urgent</c>; anything else
/// is shown as <c>info</c>.
/// </summary>
public sealed record AnnouncementPayload(
    string Message,
    string? Url,
    string Level);

/// <summary>
/// The shared status-page payload (client/core/SPEC.md CORE-010) plus the
/// Windows-only monitor state, last error, and log directory. The new members
/// are optional so the existing positional constructions (tests, defaults)
/// keep working; <see cref="StatusPayloads.Monitor"/> always sets every one.
/// </summary>
public sealed record MonitorStatusPayload(
    string State,
    bool LoggedIn,
    int PendingRequestCount,
    long? LastScreenshotAtMs,
    string? LastError,
    string? AccountEmail = null,
    string? DeviceId = null,
    string? DeviceName = null,
    int? PartnerCount = null,
    int PendingBatchCount = 0,
    long? LastLoopAtMs = null,
    long? LastScreenshotAttemptAtMs = null,
    string? LastSkipReason = null,
    long? LastBatchAtMs = null,
    IReadOnlyList<StatusErrorPayload>? RecentErrors = null,
    string? ApiBaseUrl = null,
    long? CaptureIntervalSeconds = null,
    long? BatchWindowSeconds = null,
    string? LogDirectory = null,
    string? WebAppUrl = null,
    AnnouncementPayload? Announcement = null,
    bool MonitoringStopped = false,
    long? MonitoringStoppedAtMs = null,
    string Headline = "waiting",
    bool EmailUnconfirmed = false);

/// <summary>
/// What a "Test Screenshot" run actually did, once its batch has had a chance
/// to reach the server. <c>Outcome</c> is the stable code
/// (<c>uploaded</c>/<c>not_captured</c>/<c>paused</c>/<c>pending</c>); <c>Message</c> is the
/// wording every platform shows, from <c>virtue_core::force_capture</c>.
/// </summary>
public sealed record ForceCapturePayload(
    string Outcome,
    string Message);

/// <summary>The payloads the view model reads, built from the core's status and <see cref="MonitorInfo"/>.</summary>
public static class StatusPayloads
{
    public static SessionStatusPayload Session(CoreServiceStatus status, MonitorInfo info) =>
        new(
            LoggedIn: status.IsAuthenticated,
            DeviceId: status.DeviceId,
            Email: status.AccountEmail,
            BuildLabel: info.BuildLabel,
            RememberedServer: status.RememberedServer);

    public static MonitorStatusPayload Monitor(CoreServiceStatus status, MonitorInfo info) =>
        new(
            State: info.State,
            LoggedIn: status.IsAuthenticated,
            PendingRequestCount: status.PendingRequestCount,
            LastScreenshotAtMs: status.LastScreenshotAtMs,
            LastError: info.LastError,
            AccountEmail: status.AccountEmail,
            DeviceId: status.DeviceId,
            DeviceName: status.DeviceName,
            PartnerCount: status.PartnerCount,
            PendingBatchCount: status.PendingBatchCount,
            LastLoopAtMs: status.LastLoopAtMs,
            LastScreenshotAttemptAtMs: status.LastScreenshotAttemptAtMs,
            LastSkipReason: CoreServiceStatus.SkipReasonLabel(status.LastSkipReason),
            LastBatchAtMs: status.LastBatchAtMs,
            RecentErrors: status.RecentErrors ?? [],
            ApiBaseUrl: status.ApiBaseUrl,
            CaptureIntervalSeconds: status.CaptureIntervalSeconds,
            BatchWindowSeconds: status.BatchWindowSeconds,
            LogDirectory: info.LogDirectory,
            WebAppUrl: status.WebAppUrl,
            Announcement: status.Announcement,
            MonitoringStopped: status.MonitoringStopped,
            MonitoringStoppedAtMs: status.MonitoringStopped ? status.MonitoringStoppedAtMs : null,
            Headline: status.Headline,
            EmailUnconfirmed: status.EmailUnconfirmed ?? false);
}
