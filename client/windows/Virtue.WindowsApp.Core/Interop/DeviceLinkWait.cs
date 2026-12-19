namespace Virtue.WindowsApp.Core.Interop;

/// <summary>What to do with a failed <c>FinishLink</c> (CLIENT-004, CORE-036).</summary>
public static class DeviceLinkWait
{
    public const string ExpiredMessage = "The sign-in code expired. Start again.";

    /// <summary>
    /// The message the sign-in ends with, or null to keep asking: the link is not approved yet,
    /// or the server is out of reach and the link has not expired.
    /// </summary>
    public static string? EndMessage(CoreErrorException error, long nowMs, long expiresAtMs) =>
        error.Code switch
        {
            "link_pending" => null,
            "cannot_reach_server" => nowMs < expiresAtMs ? null : ExpiredMessage,
            _ => error.Message,
        };
}
