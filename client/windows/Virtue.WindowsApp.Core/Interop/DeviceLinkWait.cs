namespace Virtue.WindowsApp.Core.Interop;

/// <summary>What to do with a failed <c>FinishLink</c> (CLIENT-004, CORE-036).</summary>
public static class DeviceLinkWait
{
    public const string ExpiredMessage = "The sign-in code expired. Start again.";

    public const string NotApprovedMessage = "Not approved yet. Finish in your browser, then check again.";

    /// <summary>How long errors in a row are asked through before the app stops asking by itself.</summary>
    private const long FailingLimitMs = 120_000;

    public enum Step
    {
        /// <summary>Ask again after the poll interval. Nothing is failing.</summary>
        KeepWaiting,

        /// <summary>An error that may pass: ask again after the poll interval.</summary>
        Retry,

        /// <summary>Errors have gone on too long: show the message, and ask again only when the user does.</summary>
        Pause,

        /// <summary>Stop asking and return to the signed-out view with the message.</summary>
        End,
    }

    /// <summary>
    /// What to do next, and the message to show with it. <paramref name="failingSinceMs"/> is when
    /// the errors in a row began, or null if the last answer was not one.
    /// </summary>
    public static (Step Step, string? Message) Next(
        Exception error, long nowMs, long expiresAtMs, long? failingSinceMs)
    {
        var code = (error as CoreErrorException)?.Code;
        if (code == "link_pending")
        {
            return (Step.KeepWaiting, null);
        }
        if (code == "link_expired")
        {
            return (Step.End, error.Message);
        }
        if (nowMs >= expiresAtMs)
        {
            return (Step.End, ExpiredMessage);
        }
        if (code == "cannot_reach_server")
        {
            return (Step.KeepWaiting, null);
        }
        return nowMs - failingSinceMs >= FailingLimitMs ? (Step.Pause, error.Message) : (Step.Retry, null);
    }
}
