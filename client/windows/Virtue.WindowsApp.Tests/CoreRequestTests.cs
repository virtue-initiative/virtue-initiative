using System.Text.Json.Nodes;
using Virtue.WindowsApp.Core.Interop;
using Xunit;

namespace Virtue.WindowsApp.Tests;

public sealed class CoreRequestTests
{
    private static readonly JsonObject Vectors = (JsonObject)JsonNode.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "vectors", "requests.json")))!;

    private static JsonNode Example(string group, string name) => Vectors[group]![name]!;

    private static void AssertSameJson(JsonNode expected, string actual) =>
        Assert.True(
            JsonNode.DeepEquals(expected, JsonNode.Parse(actual)),
            $"expected {expected.ToJsonString()}, got {actual}");

    private static CoreReply Reply(string name) => CoreReply.Parse(Example("replies", name).ToJsonString());

    // CORE-031: the requests the app builds match the shared examples.
    [Fact]
    public void BuildsTheExampleRequests()
    {
        AssertSameJson(Example("requests", "status"), CoreRequest.Status);
        AssertSameJson(Example("requests", "logout"), CoreRequest.Logout);
        AssertSameJson(Example("requests", "force_capture"), CoreRequest.ForceCapture);
        AssertSameJson(Example("requests", "note_user_start"), CoreRequest.NoteUserStart);
        AssertSameJson(
            Example("requests", "start_link"),
            CoreRequest.StartLink("Ada's laptop", "virtue.example.org"));
        AssertSameJson(
            Example("requests", "start_link_default_server"),
            CoreRequest.StartLink("Ada's laptop", null));
        AssertSameJson(
            Example("requests", "finish_link"),
            CoreRequest.FinishLink("dlt_0123", "Ada's laptop", "virtue.example.org"));
        AssertSameJson(
            Example("requests", "finish_link_default_server"),
            CoreRequest.FinishLink("dlt_0123", "Ada's laptop", null));
        AssertSameJson(
            Example("requests", "report_issue"),
            CoreRequest.ReportIssue("Monitoring stopped after an update.", "ada@example.org", true));
        AssertSameJson(
            Example("requests", "report_issue_anonymous"),
            CoreRequest.ReportIssue("Monitoring stopped after an update.", "  ", false));
    }

    // CORE-031: the app reads the shared example replies.
    [Fact]
    public void ReadsTheExampleReplies()
    {
        Assert.Equal("dev_0123", Reply("logged_in").Field("device_id"));
        Assert.Equal("Ack", Reply("ack").Kind);
        Assert.Null(Reply("ack").ErrorMessage);
        Assert.Equal(
            new DeviceLinkPayload(
                "dlt_0123",
                "WDJB-MJHT",
                "https://app.example.org/link?code=WDJB-MJHT",
                "https://app.example.org/signup?to=%2Flink%3Fcode%3DWDJB-MJHT",
                "https://app.example.org/link",
                1765000006000,
                3),
            Reply("link_started").Link);
        Assert.Null(Reply("ack").Link);

        var status = Reply("status").Status!;
        Assert.True(status.IsAuthenticated);
        Assert.True(status.IsRunning);
        Assert.True(status.MonitoringStopped);
        Assert.Equal(1765000005000, status.MonitoringStoppedAtMs);
        Assert.Equal("ada@example.org", status.AccountEmail);
        Assert.True(status.EmailUnconfirmed);
        Assert.Equal("dev_0123", status.DeviceId);
        Assert.Equal("paused", status.Headline);
        Assert.Equal("Ada's laptop", status.DeviceName);
        Assert.Equal(2, status.PartnerCount);
        Assert.Equal(3, status.PendingBatchCount);
        Assert.Equal(3, status.PendingRequestCount);
        Assert.Equal(1765000000000, status.LastLoopAtMs);
        Assert.Equal(1765000001000, status.LastScreenshotAttemptAtMs);
        Assert.Equal(1765000002000, status.LastScreenshotAtMs);
        Assert.Equal("locked_or_screensaver", status.LastSkipReason);
        Assert.Equal(1765000003000, status.LastBatchAtMs);
        Assert.Equal(new StatusErrorPayload(1765000004000, "batch upload", "Server error"), status.RecentErrors![0]);
        Assert.Equal("https://api.example.org", status.ApiBaseUrl);
        Assert.Equal("https://app.example.org", status.WebAppUrl);
        Assert.Equal("virtue.example.org", status.RememberedServer);
        Assert.Equal(300, status.CaptureIntervalSeconds);
        Assert.Equal(3600, status.BatchWindowSeconds);
        Assert.Equal(
            new AnnouncementPayload("Update Virtue this week.", "https://example.org/update", "urgent"),
            status.Announcement);
        Assert.Equal(5, status.ProtocolVersion);

        var captured = Reply("captured");
        Assert.Equal("not_captured", captured.Field("outcome"));
        Assert.Equal("No screenshot was taken because the screen was locked.", captured.Field("message"));
        Assert.Equal("paused", Reply("captured_paused").Field("outcome"));

        Assert.Equal("failed", Reply("error").ErrorCode);
        Assert.Equal("Sign in failed. Server error.", Reply("error").ErrorMessage);
        Assert.Equal("not_running", Reply("error_not_running").ErrorCode);
        Assert.Null(Reply("error").ErrorDetails);
    }

    // CLIENT-004, CLIENT-015: an error shows the core's message as it is, with its code and
    // details kept apart from it.
    [Fact]
    public void AnErrorKeepsTheCoresMessageCodeAndDetails()
    {
        var reply = Reply("error_from_server");
        var ex = Assert.Throws<CoreErrorException>(() => reply.ThrowIfError());
        Assert.Equal("Wrong email or password.", ex.Message);
        Assert.Equal("invalid_credentials", ex.Code);
        Assert.Equal("{\"attempts_left\":4}", ex.Details);
    }

    // CORE-036: the code that finishes a sign-in never reaches a log through the payload's text.
    [Fact]
    public void ALinksTextLeavesOutItsDeviceCode()
    {
        Assert.DoesNotContain("dlt_", Reply("link_started").Link!.ToString());
    }

    // CLIENT-015: an error with no message reads as CORE-032's `failed` sentence.
    [Fact]
    public void AnErrorWithNoMessageGetsTheFailedSentence()
    {
        var reply = CoreReply.Parse("""{"Error":{"code":"failed","message":" "}}""");
        Assert.Equal(CoreReply.FailedMessage, reply.ErrorMessage);
    }

    // CLIENT-015: the status page's payload comes from the core's status and the monitor's own facts.
    [Fact]
    public void BuildsTheStatusPayloadsFromTheCoreStatus()
    {
        var status = Reply("status").Status!;
        var info = new MonitorInfo("running", null, @"C:\ProgramData\Virtue\logs", "0.1.10");

        var monitor = StatusPayloads.Monitor(status, info);
        Assert.Equal("running", monitor.State);
        Assert.True(monitor.LoggedIn);
        Assert.Equal("Screen locked or screensaver active", monitor.LastSkipReason);
        Assert.Equal(@"C:\ProgramData\Virtue\logs", monitor.LogDirectory);
        Assert.Equal("https://app.example.org", monitor.WebAppUrl);

        var session = StatusPayloads.Session(status, info);
        Assert.True(session.LoggedIn);
        Assert.Equal("ada@example.org", session.Email);
        Assert.Equal("0.1.10", session.BuildLabel);
        Assert.Equal("virtue.example.org", session.RememberedServer);

        // CLIENT-040: so does whether the email still needs confirming.
        Assert.True(monitor.EmailUnconfirmed);
        // CORE-033: the pause and when it began reach the window.
        Assert.True(monitor.MonitoringStopped);
        // CORE-010: so does the headline the core picked.
        Assert.Equal("paused", monitor.Headline);
        Assert.Equal(1765000005000, monitor.MonitoringStoppedAtMs);
    }

    // CLIENT-015: a reply that is not JSON surfaces as a `failed` error, with what came back
    // kept as its details rather than shown.
    [Fact]
    public void AReplyThatIsNotJsonIsAnError()
    {
        var reply = CoreReply.Parse("not json");
        Assert.Equal("Error", reply.Kind);
        var ex = Assert.Throws<CoreErrorException>(() => reply.ThrowIfError());
        Assert.Equal("failed", ex.Code);
        Assert.Equal(CoreReply.FailedMessage, ex.Message);
        Assert.Contains("not json", ex.Details);
    }
}
