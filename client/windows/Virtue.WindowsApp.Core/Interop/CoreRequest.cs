using System.Text.Json;
using System.Text.Json.Nodes;

namespace Virtue.WindowsApp.Core.Interop;

/// <summary>
/// CORE-030 requests, as the JSON the core decodes: a bare name for a request
/// without fields, and <c>{"Name": {fields}}</c> otherwise. An absent optional
/// field is left out.
/// </summary>
public static class CoreRequest
{
    public const string Status = "\"Status\"";
    public const string Logout = "\"Logout\"";
    public const string ForceCapture = "\"ForceCapture\"";
    public const string NoteUserStart = "\"NoteUserStart\"";

    /// <summary>Asks for a device link (CORE-036).</summary>
    /// <param name="server">A self-hosted server address, or null for the default server (CLIENT-034).</param>
    public static string StartLink(string deviceName, string? server)
    {
        var fields = new JsonObject { ["device_name"] = deviceName };
        if (server is not null)
        {
            fields["server"] = server;
        }
        return Named("StartLink", fields);
    }

    /// <summary>Signs in with the link, once the user has approved it (CORE-036).</summary>
    public static string FinishLink(string deviceCode, string deviceName, string? server)
    {
        var fields = new JsonObject
        {
            ["device_code"] = deviceCode,
            ["device_name"] = deviceName,
        };
        if (server is not null)
        {
            fields["server"] = server;
        }
        return Named("FinishLink", fields);
    }

    /// <param name="contactEmail">Left out when null or blank.</param>
    public static string ReportIssue(string message, string? contactEmail, bool includeLogs)
    {
        var fields = new JsonObject { ["message"] = message };
        if (!string.IsNullOrWhiteSpace(contactEmail))
        {
            fields["contact_email"] = contactEmail.Trim();
        }
        fields["include_logs"] = includeLogs;
        return Named("ReportIssue", fields);
    }

    private static string Named(string name, JsonObject fields) =>
        new JsonObject { [name] = fields }.ToJsonString();
}

/// <summary>
/// A CORE-030 reply: its kind (<c>Ack</c>, <c>Status</c>, <c>Error</c>, ...)
/// and its fields, if any.
/// </summary>
public sealed class CoreReply
{
    private static readonly JsonSerializerOptions CoreOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = true,
    };

    private CoreReply(string kind, JsonElement? body)
    {
        Kind = kind;
        Body = body;
    }

    public string Kind { get; }

    public JsonElement? Body { get; }

    /// <summary>
    /// CORE-032's message for the <c>failed</c> code, for a reply the app
    /// cannot read or one with no message (CLIENT-015).
    /// </summary>
    public const string FailedMessage =
        "Something went wrong in Virtue. Try again, and report an issue if it keeps happening.";

    /// <summary>The message of an <c>Error</c> reply, to show as it is, or null for any other.</summary>
    public string? ErrorMessage =>
        Kind == "Error"
            ? (Field("message") is { } message && !string.IsNullOrWhiteSpace(message) ? message : FailedMessage)
            : null;

    /// <summary>The code of an <c>Error</c> reply, for branching on, or null for any other.</summary>
    public string? ErrorCode => Kind == "Error" ? Field("code") ?? "failed" : null;

    /// <summary>The details of an <c>Error</c> reply, for developers only, or null.</summary>
    public string? ErrorDetails => Kind == "Error" ? Field("details") : null;

    /// <summary>
    /// Reads a reply. Anything that is not one reads as a <c>failed</c> error reply, and
    /// <paramref name="logUnreadable"/>, if given, is told what was received (CLIENT-015).
    /// </summary>
    public static CoreReply Parse(string json, Action<string>? logUnreadable = null)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                return new CoreReply(root.GetString()!, null);
            }
            if (root.ValueKind == JsonValueKind.Object)
            {
                foreach (var property in root.EnumerateObject())
                {
                    return new CoreReply(property.Name, property.Value.Clone());
                }
            }
        }
        catch (JsonException)
        {
        }
        var details = $"Interop call returned a non-JSON payload: {json}";
        logUnreadable?.Invoke(details);
        return Failed(details);
    }

    /// <summary>A <c>failed</c> error with CORE-032's sentence, keeping <paramref name="details"/> for the log.</summary>
    public static CoreReply Failed(string details) =>
        new("Error", JsonSerializer.SerializeToElement(new { code = "failed", message = FailedMessage, details }));

    public string? Field(string name) =>
        Body is { ValueKind: JsonValueKind.Object } body
        && body.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    /// <summary>The status of a <c>Status</c> reply (CORE-010), or null for any other.</summary>
    public CoreServiceStatus? Status =>
        Kind == "Status" && Body is { } body && body.TryGetProperty("status", out var status)
            ? status.Deserialize<CoreServiceStatus>(CoreOptions)
            : null;

    /// <summary>The link of a <c>LinkStarted</c> reply (CORE-036), or null for any other.</summary>
    public DeviceLinkPayload? Link =>
        Kind == "LinkStarted" && Body is { } body && body.TryGetProperty("link", out var link)
            ? link.Deserialize<DeviceLinkPayload>(CoreOptions)
            : null;

    /// <summary>Throws the error of an <c>Error</c> reply, as every other interop failure does.</summary>
    public CoreReply ThrowIfError()
    {
        if (ErrorMessage is { } message)
        {
            throw new CoreErrorException(ErrorCode!, message, ErrorDetails);
        }
        return this;
    }
}

/// <summary>
/// An <c>Error</c> reply (CORE-032). <see cref="Exception.Message"/> is the
/// core's sentence, shown as it is; <see cref="Code"/> is for branching on and
/// <see cref="Details"/> for the log, never for display (CLIENT-015). The
/// native layer logs the errors it sends; <see cref="RustInteropClient.Request"/>
/// logs a reply it cannot read.
/// </summary>
public sealed class CoreErrorException(string code, string message, string? details)
    : InvalidOperationException(message)
{
    public string Code { get; } = code;

    public string? Details { get; } = details;
}

/// <summary>
/// The core's status (client/core/SPEC.md CORE-010), as the <c>Status</c>
/// reply carries it.
/// </summary>
public sealed class CoreServiceStatus
{
    public bool IsAuthenticated { get; init; }
    public bool IsRunning { get; init; }
    /// <summary>Whether the user paused monitoring (CORE-033), and since when.</summary>
    public bool MonitoringStopped { get; init; }
    public long? MonitoringStoppedAtMs { get; init; }
    public string? AccountEmail { get; init; }
    /// <summary>True while the account's email is not confirmed, and null otherwise (CLIENT-040).</summary>
    public bool? EmailUnconfirmed { get; init; }
    public string? DeviceId { get; init; }
    public string? DeviceName { get; init; }
    public int? PartnerCount { get; init; }
    public int PendingBatchCount { get; init; }
    public int PendingRequestCount { get; init; }
    public long? LastLoopAtMs { get; init; }
    public long? LastScreenshotAttemptAtMs { get; init; }
    public long? LastScreenshotAtMs { get; init; }
    public string? LastSkipReason { get; init; }
    public long? LastBatchAtMs { get; init; }
    public IReadOnlyList<StatusErrorPayload>? RecentErrors { get; init; }
    public string? ApiBaseUrl { get; init; }
    public string? WebAppUrl { get; init; }
    public string? RememberedServer { get; init; }
    public long CaptureIntervalSeconds { get; init; }
    public long BatchWindowSeconds { get; init; }
    public AnnouncementPayload? Announcement { get; init; }
    /// <summary>
    /// The headline row the core picked (CORE-010): <c>signed_out</c>, <c>paused</c>,
    /// <c>needs_attention</c>, <c>active</c> or <c>waiting</c> (CLIENT-006).
    /// </summary>
    public string Headline { get; init; } = "signed_out";
    /// <summary>0 from a core older than CORE-030.</summary>
    public int ProtocolVersion { get; init; }

    /// <summary>The words the status page shows for <see cref="LastSkipReason"/>.</summary>
    public static string? SkipReasonLabel(string? reason) => reason switch
    {
        null => null,
        "static_screen" => "Screen unchanged since the last upload",
        "locked_or_screensaver" => "Screen locked or screensaver active",
        "capture_failed" => "Capture failed",
        _ => "Unknown",
    };
}

/// <summary>
/// What the app shows beside the core's status: the in-process monitor's
/// state and last error, the log directory and the build label (CLIENT-015).
/// </summary>
public sealed record MonitorInfo(
    string State,
    string? LastError,
    string? LogDirectory,
    string BuildLabel);
