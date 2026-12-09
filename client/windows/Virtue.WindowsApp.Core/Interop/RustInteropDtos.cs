namespace Virtue.WindowsApp.Core.Interop;

public sealed record SessionStatusPayload(
    bool LoggedIn,
    string? DeviceId,
    string? Email,
    string BuildLabel,
    string? RememberedServer = null);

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
/// keep working; the Rust side always sends every key.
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
    int PendingHashCount = 0,
    int PendingBatchCount = 0,
    long? LastLoopAtMs = null,
    long? LastScreenshotAttemptAtMs = null,
    string? LastSkipReason = null,
    long? LastBatchAtMs = null,
    IReadOnlyList<StatusErrorPayload>? RecentErrors = null,
    string? ApiBaseUrl = null,
    string? HashBaseUrl = null,
    long? CaptureIntervalSeconds = null,
    long? BatchWindowSeconds = null,
    string? LogDirectory = null,
    string? WebAppUrl = null,
    AnnouncementPayload? Announcement = null,
    bool MonitoringStopped = false,
    long? MonitoringStoppedAtMs = null);

/// <summary>
/// What a "Test Screenshot" run actually did, once its batch has had a chance
/// to reach the server. <c>Outcome</c> is the stable code
/// (<c>uploaded</c>/<c>not_captured</c>/<c>pending</c>); <c>Message</c> is the
/// wording every platform shows, from <c>virtue_core::force_capture</c>.
/// </summary>
public sealed record ForceCapturePayload(
    string Outcome,
    string Message);

internal sealed record LoginRequest(
    string Email,
    string Password,
    string? DeviceName,
    string? Server);

internal sealed record ReportIssueRequest(
    string Message,
    string? ContactEmail,
    bool IncludeLogs);
