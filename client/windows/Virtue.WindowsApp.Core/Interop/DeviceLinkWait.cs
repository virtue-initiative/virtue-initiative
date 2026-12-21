namespace Virtue.WindowsApp.Core.Interop;

/// <summary>What to do with a failed <c>FinishLink</c> (CLIENT-004, CORE-036).</summary>
public static class DeviceLinkWait
{
    public const string ExpiredMessage = "The sign-in code expired. Start again.";

    public const string NotApprovedMessage = "Not approved yet. Finish in your browser, then check again.";

    public const string StoppedMessage = "When you have finished in your browser, select \"Check if approved\".";

    /// <summary>How long the app asks by itself, so that one left open does not keep calling the server.</summary>
    public const long AutoAskMs = 120_000;

    /// <summary>
    /// The message the sign-in ends with, or null to keep waiting: the link is not approved yet,
    /// or the error may pass before the link expires.
    /// </summary>
    public static string? EndMessage(Exception error, long nowMs, long expiresAtMs) =>
        (error as CoreErrorException)?.Code switch
        {
            "link_pending" => null,
            "link_expired" => error.Message,
            _ => nowMs < expiresAtMs ? null : ExpiredMessage,
        };

    /// <summary>What went wrong, or null if the link is only waiting.</summary>
    public static string? Problem(Exception error) =>
        error is CoreErrorException { Code: "link_pending" } ? null : error.Message;
}
