using Virtue.WindowsApp.Core.Interop;
using Virtue.WindowsApp.Core.Tray;
using Virtue.WindowsApp.Core.ViewModels;
using Xunit;

namespace Virtue.WindowsApp.Tests;

public sealed class SessionViewModelTests
{
    // CLIENT-027: before the first status load the app shows Loading... and the loading state.
    [Fact]
    public void BeforeAnyRefresh_ReportsLoadingState()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        Assert.False(viewModel.HasLoadedStatus);
        Assert.Equal("loading", viewModel.MonitorState);
        Assert.Equal("Loading...", viewModel.LoggedInText);
        Assert.Equal("Loading...", viewModel.AccountSummary);
        Assert.Equal("Virtue: loading status", viewModel.TrayTooltip);
    }

    // CLIENT-027: the tray tooltip gains " (update ready)" while an update is staged.
    [Fact]
    public void NotifyUpdateStaged_AppendsUpdateReadySuffixToTrayTooltip()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        viewModel.NotifyUpdateStaged();

        Assert.True(viewModel.UpdateReady);
        Assert.Equal("Virtue: loading status (update ready)", viewModel.TrayTooltip);
    }

    // CLIENT-029: the restart countdown text is exposed to the window (design test).
    [Fact]
    public void SetUpdateCountdownText_UpdatesProperty()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        Assert.Null(viewModel.UpdateCountdownText);

        viewModel.SetUpdateCountdownText("42m");

        Assert.Equal("42m", viewModel.UpdateCountdownText);
    }

    // CLIENT-029: leaving the staged state clears the notice, countdown and tooltip suffix.
    [Fact]
    public void NotifyUpdateUnstaged_ClearsTheNoticeCountdownAndTooltipSuffix()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        viewModel.NotifyUpdateStaged();
        viewModel.SetUpdateCountdownText("42m");

        var changed = new List<string?>();
        viewModel.PropertyChanged += (_, e) => changed.Add(e.PropertyName);

        viewModel.NotifyUpdateUnstaged();

        Assert.False(viewModel.UpdateReady);
        Assert.Null(viewModel.UpdateCountdownText);
        Assert.Equal("Virtue: loading status", viewModel.TrayTooltip);
        Assert.Contains(nameof(SessionViewModel.UpdateReady), changed);
        Assert.Contains(nameof(SessionViewModel.UpdateCountdownText), changed);
        Assert.Contains(nameof(SessionViewModel.TrayTooltip), changed);
    }

    // CLIENT-029: the update check line is exposed to the window (design test).
    [Fact]
    public void ReportUpdateCheck_SetsTheLineAndRaisesPropertyChanged()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        Assert.Null(viewModel.UpdateCheckStatusText);

        var changed = new List<string?>();
        viewModel.PropertyChanged += (_, e) => changed.Add(e.PropertyName);
        viewModel.ReportUpdateCheck("No updates found.", checking: false);

        Assert.Equal("No updates found.", viewModel.UpdateCheckStatusText);
        Assert.Contains(nameof(SessionViewModel.UpdateCheckStatusText), changed);
    }

    // CLIENT-027: the window toasts each result of a check it started, even one that repeats the last line.
    [Fact]
    public void ReportUpdateCheck_ReportsEveryResultAndWhetherItIsStillChecking()
    {
        var viewModel = new SessionViewModel(new FakeRustInteropClient(), "0.0.5.1234");
        var reports = 0;
        viewModel.UpdateCheckReported += (_, _) => reports++;

        viewModel.ReportUpdateCheck("Checking for updates...", checking: true);
        Assert.True(viewModel.IsCheckingForUpdates);

        viewModel.ReportUpdateCheck("Update already downloaded.", checking: false);
        viewModel.ReportUpdateCheck("Update already downloaded.", checking: false);

        Assert.False(viewModel.IsCheckingForUpdates);
        Assert.Equal(3, reports);
    }

    // CLIENT-004: Sign in opens the link's page, waits while it is pending, then signs in under
    // the machine name, refreshes the status and asks for the window.
    [Fact]
    public async Task SignInAsync_OpensThePageAndSignsInOnceApproved()
    {
        var fakeClient = new FakeRustInteropClient
        {
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null, Headline: "active"),
            FinishErrors = new([Pending(), Pending()]),
        };
        var waits = new List<TimeSpan>();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", span =>
        {
            waits.Add(span);
            return Task.CompletedTask;
        });
        var opened = new List<string>();
        viewModel.OpenPageRequested += (_, url) => opened.Add(url);
        var cameBack = false;
        viewModel.SignedInFromBrowser += (_, _) => cameBack = viewModel.LoggedIn;

        await viewModel.SignInAsync(createAccount: false);

        Assert.Equal([FakeRustInteropClient.Link.LinkUrl], opened);
        Assert.Equal((Environment.MachineName, null), fakeClient.LastStartLink);
        Assert.Equal((FakeRustInteropClient.Link.DeviceCode, Environment.MachineName, null), fakeClient.LastFinishLink);
        Assert.Equal(Enumerable.Repeat(TimeSpan.FromSeconds(3), 3), waits);
        Assert.Null(viewModel.PendingLink);
        Assert.Null(viewModel.ErrorText);
        Assert.Equal("Monitoring active", viewModel.Headline);
        Assert.True(cameBack);
    }

    // CLIENT-004: Create account opens the sign-up page instead, and opens it again when asked.
    [Fact]
    public async Task SignInAsync_OpensTheSignUpPageToCreateAnAccount()
    {
        var wait = new TaskCompletionSource();
        var viewModel = new SessionViewModel(new FakeRustInteropClient(), "0.0.5.1234", _ => wait.Task);
        var opened = new List<string>();
        viewModel.OpenPageRequested += (_, url) => opened.Add(url);

        var signIn = viewModel.SignInAsync(createAccount: true);
        await UntilAsync(() => viewModel.PendingLink is not null);
        viewModel.OpenLinkPage();
        wait.SetResult();
        await signIn;

        Assert.Equal(
            [FakeRustInteropClient.Link.SignupUrl, FakeRustInteropClient.Link.SignupUrl],
            opened);
    }

    // CLIENT-004: while a sign-in waits, the app shows its code and nothing else has to wait for it.
    [Fact]
    public async Task SignInAsync_ShowsTheCodeWithoutBeingBusy()
    {
        var viewModel = new SessionViewModel(
            new FakeRustInteropClient(), "0.0.5.1234", _ => new TaskCompletionSource().Task);

        var signIn = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.PendingLink is not null);

        Assert.Equal("WDJB-MJHT", viewModel.PendingLink!.UserCode);
        Assert.False(viewModel.IsBusy);
        Assert.False(viewModel.LoggedIn);
        Assert.Equal("app.example.org/link", SessionViewModel.ShortAddress(viewModel.PendingLink.EnterUrl));
        viewModel.CancelSignIn();
        await signIn;
    }

    // CLIENT-004: coming back to the app asks for the result at once.
    [Fact]
    public async Task CheckLinkNow_AsksBeforeTheIntervalIsOver()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", _ => new TaskCompletionSource().Task);

        var signIn = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.PendingLink is not null);
        Assert.Null(fakeClient.LastFinishLink);
        viewModel.CheckLinkNow();
        await signIn;

        Assert.True(viewModel.LoggedIn);
    }

    // CLIENT-004: Cancel stops asking and returns to the signed-out view, with no error.
    [Fact]
    public async Task CancelSignIn_StopsAsking()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", _ => new TaskCompletionSource().Task);

        var signIn = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.PendingLink is not null);
        viewModel.CancelSignIn();
        await signIn;

        Assert.Null(fakeClient.LastFinishLink);
        Assert.Null(viewModel.PendingLink);
        Assert.Null(viewModel.ErrorText);
        Assert.False(viewModel.LoggedIn);
    }

    // CLIENT-004: a cancelled sign-in that goes through anyway leaves nothing for a newer one to do.
    [Fact]
    public async Task SignInAsync_DropsALinkThatStartedBeforeACancelledOneWentThrough()
    {
        using var finish = new ManualResetEventSlim();
        using var start = new ManualResetEventSlim();
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", _ => new TaskCompletionSource().Task);
        var pages = 0;
        viewModel.OpenPageRequested += (_, _) => pages++;

        var first = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.PendingLink is not null);
        fakeClient.BeforeFinishLink = finish.Wait;
        viewModel.CheckLinkNow();
        await UntilAsync(() => fakeClient.LastFinishLink is not null);
        viewModel.CancelSignIn();

        fakeClient.BeforeStartLink = start.Wait;
        var second = viewModel.SignInAsync(createAccount: false);
        viewModel.AdvancedExpanded = true;
        finish.Set();
        // The first sign-in closes Advanced once it has gone through.
        await UntilAsync(() => !viewModel.AdvancedExpanded);
        start.Set();
        await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.True(viewModel.LoggedIn);
        Assert.Null(viewModel.PendingLink);
        Assert.Equal(1, pages);
    }

    // CLIENT-004: an expired link returns to the signed-out view with the core's message.
    [Fact]
    public async Task SignInAsync_EndsWhenTheLinkExpires()
    {
        var fakeClient = new FakeRustInteropClient
        {
            FinishErrors = new([Pending(), new CoreErrorException("link_expired", DeviceLinkWait.ExpiredMessage, null)]),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        await viewModel.SignInAsync(createAccount: false);

        Assert.Null(viewModel.PendingLink);
        Assert.Equal("The sign-in code expired. Start again.", viewModel.ErrorText);
        Assert.False(viewModel.LoggedIn);
    }

    // CORE-036: a server out of reach is asked again until the link expires.
    [Fact]
    public async Task SignInAsync_KeepsAskingWhileTheServerIsOutOfReach()
    {
        var offline = new CoreErrorException("cannot_reach_server", "Can't reach Virtue.", null);
        var now = FakeRustInteropClient.Link.ExpiresAtMs - 1;

        var back = new SessionViewModel(
            new FakeRustInteropClient { FinishErrors = new([offline]) }, "0.0.5.1234", NoDelay, () => now);
        await back.SignInAsync(createAccount: false);
        Assert.True(back.LoggedIn);

        var expired = new SessionViewModel(
            new FakeRustInteropClient { FinishErrors = new([offline, offline]) },
            "0.0.5.1234",
            NoDelay,
            () => now++);
        await expired.SignInAsync(createAccount: false);
        Assert.False(expired.LoggedIn);
        Assert.Equal("The sign-in code expired. Start again.", expired.ErrorText);
    }

    // CORE-036: whatever the answers, only the user's own checks ask after two minutes (CLIENT-004).
    [Theory]
    [InlineData("link_pending", "When you have finished in your browser, select \"Check if approved\".")]
    [InlineData("internal_error", "Server error.")]
    [InlineData("cannot_reach_server", "Server error.")]
    public async Task SignInAsync_StopsAskingByItselfAfterTwoMinutes(string code, string note)
    {
        var answer = new CoreErrorException(code, "Server error.", null);
        var now = 0L;
        var fakeClient = new FakeRustInteropClient
        {
            FinishErrors = new(Enumerable.Repeat(answer, 60).Append(Pending())),
        };
        var viewModel = new SessionViewModel(
            fakeClient,
            "0.0.5.1234",
            wait =>
            {
                now += (long)wait.TotalMilliseconds;
                return Task.CompletedTask;
            },
            () => now);

        var signIn = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.LinkNote is not null);
        Assert.Equal(note, viewModel.LinkNote);
        Assert.Equal(code != "link_pending", viewModel.LinkNoteIsError);
        Assert.NotNull(viewModel.PendingLink);
        var asked = 61 - fakeClient.FinishErrors.Count;
        Assert.Equal(120 / FakeRustInteropClient.Link.PollIntervalSeconds, asked);

        // One check is one question.
        viewModel.CheckLinkByUser();
        await UntilAsync(() => fakeClient.FinishErrors.Count == 60 - asked);
        await Task.Delay(50);
        Assert.Equal(60 - asked, fakeClient.FinishErrors.Count);

        fakeClient.FinishErrors.Clear();
        viewModel.CheckLinkByUser();
        await signIn.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.True(viewModel.LoggedIn);
    }

    // CLIENT-004: a check by the user says that the link is still waiting.
    [Fact]
    public async Task CheckLinkByUser_SaysWhenTheLinkIsNotApprovedYet()
    {
        var fakeClient = new FakeRustInteropClient { FinishErrors = new([Pending()]) };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", _ => new TaskCompletionSource().Task);

        var signIn = viewModel.SignInAsync(createAccount: false);
        await UntilAsync(() => viewModel.PendingLink is not null);
        viewModel.CheckLinkByUser();
        await UntilAsync(() => viewModel.LinkNote is not null);
        Assert.Equal("Not approved yet. Finish in your browser, then check again.", viewModel.LinkNote);

        viewModel.CancelSignIn();
        await signIn;
    }

    // CLIENT-040: an unconfirmed email shows the reminder while signed in, and only then.
    [Theory]
    [InlineData(true, true, "Confirm your email. Open the link we sent to ada@example.org.")]
    [InlineData(true, false, null)]
    [InlineData(false, true, null)]
    public async Task ConfirmEmailReminder_FollowsTheStatus(bool loggedIn, bool unconfirmed, string? expected)
    {
        var viewModel = new SessionViewModel(
            new FakeRustInteropClient
            {
                SessionStatus = new SessionStatusPayload(loggedIn, "device-1", "ada@example.org", "build-1"),
                MonitorStatus = new MonitorStatusPayload(
                    "running", loggedIn, 0, null, null, Headline: "active", EmailUnconfirmed: unconfirmed),
            },
            "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal(expected, viewModel.ConfirmEmailReminder);
    }

    // CLIENT-007: Status Details receives every CORE-010 field.
    [Fact]
    public async Task RefreshAsync_ExposesTheFullStatusPagePayload()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload(
                "running",
                true,
                2,
                123,
                null,
                AccountEmail: "user@example.com",
                DeviceId: "device-1",
                DeviceName: "Work Laptop",
                PartnerCount: 2,
                PendingBatchCount: 4,
                LastLoopAtMs: 500,
                LastScreenshotAttemptAtMs: 400,
                LastSkipReason: "Screen locked or screensaver active",
                LastBatchAtMs: 300,
                RecentErrors: new[] { new StatusErrorPayload(200, "batch_upload", "boom") },
                ApiBaseUrl: "https://api.example.org",
                CaptureIntervalSeconds: 300,
                BatchWindowSeconds: 60,
                LogDirectory: @"C:\ProgramData\Virtue\data\logs"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        var status = viewModel.MonitorStatus;
        Assert.NotNull(status);
        Assert.Equal("Work Laptop", status!.DeviceName);
        Assert.Equal(2, status.PartnerCount);
        Assert.Equal(4, status.PendingBatchCount);
        Assert.Equal(400, status.LastScreenshotAttemptAtMs);
        Assert.Equal("Screen locked or screensaver active", status.LastSkipReason);
        Assert.Single(status.RecentErrors!);
        Assert.Equal("https://api.example.org", status.ApiBaseUrl);
        Assert.Equal(@"C:\ProgramData\Virtue\data\logs", status.LogDirectory);
        Assert.Equal(123, viewModel.LastScreenshotAtMs);
    }

    // CLIENT-027: the device id and email fall back to the daemon's values.
    [Fact]
    public async Task RefreshAsync_FallsBackToTheDaemonsDeviceIdWhenTheSessionHasNone()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, null, null, "build-123"),
            MonitorStatus = new MonitorStatusPayload(
                "running",
                true,
                0,
                null,
                null,
                AccountEmail: "user@example.com",
                DeviceId: "device-from-daemon"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("device-from-daemon", viewModel.DeviceId);
        Assert.Equal("user@example.com", viewModel.AccountEmail);
    }

    // CLIENT-011: tray Exit stops monitoring through its own tagged call.
    [Fact]
    public async Task StopMonitoringFromTrayExitAsync_UsesExplicitTrayExitInterop()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        Assert.True(await viewModel.StopMonitoringFromTrayExitAsync());

        Assert.True(fakeClient.StopMonitoringFromTrayExitCalled);
        Assert.Equal("Monitoring stopped", viewModel.Headline);
    }

    // CLIENT-011: a stop that could not be recorded fails, says why and leaves monitoring running.
    [Fact]
    public async Task StopMonitoringFromTrayExitAsync_FailsClosedWhenTheStopIsNotRecorded()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null, Headline: "active"),
            StopMonitoringFromTrayExitError = new InvalidOperationException("could not record the stop: disk full"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        await viewModel.RefreshAsync();

        Assert.False(await viewModel.StopMonitoringFromTrayExitAsync());

        Assert.Equal("could not record the stop: disk full", viewModel.ErrorText);
        Assert.Equal("Monitoring active", viewModel.Headline);
    }

    // CLIENT-011: a failed stop offers exiting anyway only when the loop is not running.
    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task StopMonitoringFromTrayExitAsync_OffersExitAnywayOnlyWhenNothingIsMonitoring(
        bool loopRunning, bool canExitAnyway)
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
            StopMonitoringFromTrayExitError = new InvalidOperationException("could not record the stop: daemon loop is not running"),
            MonitoringLoopRunning = loopRunning,
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        await viewModel.RefreshAsync();

        Assert.False(await viewModel.StopMonitoringFromTrayExitAsync());

        Assert.Equal(canExitAnyway, viewModel.CanExitAnyway);
    }

    // CLIENT-027, CORE-033: paused monitoring reads as paused, with the time it began.
    [Fact]
    public async Task RefreshAsync_PausedSaysSinceWhen()
    {
        const long pausedAtMs = 1_761_900_000_000;
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("paused", true, 0, 123, null, Headline: "paused")
            {
                MonitoringStopped = true,
                MonitoringStoppedAtMs = pausedAtMs,
            },
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("Monitoring paused", viewModel.Headline);
        Assert.True(viewModel.IsPaused);
        Assert.Equal(
            $"Monitoring has been paused on this device since {SessionViewModel.FormatShortTime(pausedAtMs)}.",
            viewModel.StatusSentence);
    }

    // CLIENT-011, CORE-022: Resume monitoring resumes without asking.
    [Fact]
    public async Task ResumeMonitoringAsync_ResumesPausedMonitoring()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("paused", true, 0, 123, null, Headline: "paused") { MonitoringStopped = true },
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        await viewModel.RefreshAsync();

        await viewModel.ResumeMonitoringAsync();

        Assert.True(fakeClient.ResumeMonitoringCalled);
        Assert.Equal("Monitoring active", viewModel.Headline);
    }

    // CLIENT-027: signed out clears the device id, error, queue count and last screenshot.
    [Fact]
    public async Task RefreshAsync_ClearsStaleMonitorDetailsWhenSignedOut()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(false, null, null, "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 4, 123, "stale error"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.False(viewModel.LoggedIn);
        Assert.Equal("signed_out", viewModel.MonitorState);
        Assert.Null(viewModel.DeviceId);
        Assert.Null(viewModel.MonitorError);
        Assert.Equal(0, viewModel.PendingRequestCount);
        Assert.Null(viewModel.LastScreenshotAtMs);
        Assert.Equal("Signed out", viewModel.Headline);
    }

    // CLIENT-027: a signed-in session whose monitor reports signed out shows starting.
    [Fact]
    public async Task RefreshAsync_TreatsSignedOutMonitorStateAsStartingWhenSessionIsSignedIn()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("signed_out", false, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.True(viewModel.LoggedIn);
        Assert.Equal("starting", viewModel.MonitorState);
        Assert.Equal("Waiting for the first screenshot", viewModel.Headline);
    }

    // CLIENT-027: the tray menu offers Open and Exit (design test).
    [Fact]
    public void TrayMenuController_RoutesOpenAndExitEvents()
    {
        var host = new NullTrayIconHost();
        var controller = new TrayMenuController(host);
        var openRaised = false;
        var exitRaised = false;

        controller.OpenRequested += (_, _) => openRaised = true;
        controller.ExitRequested += (_, _) => exitRaised = true;

        host.RequestOpen();
        host.RequestExit();

        Assert.True(openRaised);
        Assert.True(exitRaised);
    }

    // CLIENT-015: a status payload that is not JSON surfaces as an error.
    [Fact]
    public void RustInteropJson_ThrowsForNonJsonPayload()
    {
        var ex = Assert.Throws<InvalidOperationException>(() => RustInteropJson.DeserializePayload<SessionStatusPayload>("login failed"));
        Assert.Contains("non-JSON payload", ex.Message);
    }

    // CLIENT-015: session status JSON carries loggedIn, deviceId, email and buildLabel.
    [Fact]
    public void RustInteropJson_DeserializesValidPayload()
    {
        const string json = """{"loggedIn":true,"deviceId":"dev-1","email":"u@example.com","buildLabel":"build-42"}""";

        var result = RustInteropJson.DeserializePayload<SessionStatusPayload>(json);

        Assert.True(result.LoggedIn);
        Assert.Equal("dev-1", result.DeviceId);
        Assert.Equal("u@example.com", result.Email);
        Assert.Equal("build-42", result.BuildLabel);
    }

    // CLIENT-033: monitor status JSON carries the announcement as the Rust side writes it.
    [Fact]
    public void RustInteropJson_DeserializesTheAnnouncement()
    {
        const string json = """{"state":"running","loggedIn":true,"pendingRequestCount":0,"lastScreenshotAtMs":null,"lastError":null,"announcement":{"message":"Update by hand","url":"https://virtueinitiative.org/download","level":"urgent"}}""";

        var result = RustInteropJson.DeserializePayload<MonitorStatusPayload>(json);

        Assert.Equal(
            new AnnouncementPayload("Update by hand", "https://virtueinitiative.org/download", "urgent"),
            result.Announcement);
    }

    // CLIENT-004: a failed sign-in shows the core's message as it is, with no prefix, and
    // never its details.
    [Theory]
    [InlineData("cannot_reach_server", "Can't reach Virtue. Check your internet connection and try again.")]
    [InlineData("not_running", "Virtue's background service isn't running. Restart Virtue and try again.")]
    public async Task SignInAsync_ShowsTheCoresMessageAsItIs(string code, string message)
    {
        var fakeClient = new FakeRustInteropClient
        {
            StartLinkError = new CoreErrorException(code, message, "HTTP 401 Unauthorized"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        await viewModel.SignInAsync(createAccount: false);

        Assert.Equal(message, viewModel.ErrorText);
        Assert.Null(viewModel.PendingLink);
        Assert.Null(fakeClient.LastFinishLink);
    }

    // CLIENT-034: a blank custom server box means the default server.
    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task SignInAsync_PassesNoServerForABlankBox(string input)
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234")
        {
            AdvancedExpanded = true,
            ServerAddressInput = input,
        };

        Assert.False(viewModel.HasCustomServer);
        await viewModel.SignInAsync(createAccount: false);

        Assert.Equal((Environment.MachineName, null), fakeClient.LastStartLink);
        Assert.Null(fakeClient.LastFinishLink!.Value.Server);
        Assert.Null(viewModel.ErrorText);
        // Nothing custom was used, so the next sign-in starts collapsed.
        Assert.False(viewModel.AdvancedExpanded);
    }

    // CLIENT-034: a custom server is passed on without surrounding whitespace.
    [Fact]
    public async Task SignInAsync_PassesTheCustomServer()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234")
        {
            AdvancedExpanded = true,
            ServerAddressInput = " virtue.example.org ",
        };

        Assert.True(viewModel.HasCustomServer);
        await viewModel.SignInAsync(createAccount: false);

        Assert.Equal((Environment.MachineName, "virtue.example.org"), fakeClient.LastStartLink);
        Assert.Equal("virtue.example.org", fakeClient.LastFinishLink!.Value.Server);
    }

    // CLIENT-034: a remembered custom server opens Advanced with the box filled.
    [Fact]
    public async Task RefreshAsync_OffersTheRememberedServer()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(false, null, null, "build-1", "https://virtue.example.org"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.InitializeAsync();

        Assert.True(viewModel.AdvancedExpanded);
        Assert.Equal("https://virtue.example.org", viewModel.ServerAddressInput);
    }

    // CLIENT-034: the Advanced section starts collapsed for the default server.
    [Fact]
    public async Task RefreshAsync_CollapsesAdvancedForTheDefaultServer()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(false, null, null, "build-1", null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.InitializeAsync();

        Assert.False(viewModel.AdvancedExpanded);
        Assert.Equal(string.Empty, viewModel.ServerAddressInput);
    }

    // CLIENT-034: collapsing the Advanced section clears the custom server.
    [Fact]
    public async Task CollapsingAdvanced_ClearsTheCustomServer()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234")
        {
            AdvancedExpanded = true,
            ServerAddressInput = "https://virtue.example.org",
        };

        viewModel.AdvancedExpanded = false;

        Assert.Equal(string.Empty, viewModel.ServerAddressInput);
        Assert.False(viewModel.HasCustomServer);
        await viewModel.SignInAsync(createAccount: false);
        Assert.Equal((Environment.MachineName, null), fakeClient.LastStartLink);
        Assert.Null(fakeClient.LastFinishLink!.Value.Server);
    }

    // CLIENT-034: web app links follow the self-hosted server's web app.
    [Fact]
    public async Task WebAppUrl_FollowsTheServersWebApp()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-1"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        await viewModel.InitializeAsync();
        Assert.Equal("https://app.virtueinitiative.org/partners", viewModel.WebAppUrl("/partners"));

        fakeClient.MonitorStatus = fakeClient.MonitorStatus with { WebAppUrl = "https://virtue.example.org" };
        await viewModel.RefreshAsync();
        Assert.Equal("https://virtue.example.org/partners", viewModel.WebAppUrl("/partners"));
    }

    // CLIENT-005: signing out reads as signed out.
    [Fact]
    public async Task LogoutAsync_SignsOutAndUpdatesHeadline()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.LogoutAsync();

        Assert.False(viewModel.LoggedIn);
        Assert.Equal("Signed out", viewModel.Headline);
    }

    // CLIENT-027: Exit during a running action waits for it, then still records the user stop.
    [Fact]
    public async Task StopMonitoringFromTrayExitAsync_WaitsForARunningAction()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
            ForceScreenshotAndUploadGate = new ManualResetEventSlim(false),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        var capture = viewModel.ForceCaptureAsync();
        Assert.True(viewModel.IsBusy);
        var exit = viewModel.StopMonitoringFromTrayExitAsync();
        Assert.False(exit.IsCompleted);
        Assert.False(fakeClient.StopMonitoringFromTrayExitCalled);

        fakeClient.ForceScreenshotAndUploadGate.Set();
        await capture;
        await exit;

        Assert.True(fakeClient.StopMonitoringFromTrayExitCalled);
        Assert.Equal("Monitoring stopped", viewModel.Headline);
    }

    // CLIENT-027: the headline, tray and phase agree for a state the window does not list.
    [Theory]
    [InlineData(null, "waiting", MonitorPhase.Waiting, "Waiting for the first screenshot", "Virtue: waiting for the first screenshot")]
    [InlineData(123L, "active", MonitorPhase.Active, "Monitoring active", "Virtue: monitoring active")]
    public async Task RefreshAsync_UnlistedStateFollowsTheHeadlineEverywhere(
        long? lastScreenshotAtMs, string coreHeadline, MonitorPhase expectedPhase, string expectedHeadline, string expectedTooltip)
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("some_future_state", true, 0, lastScreenshotAtMs, null, Headline: coreHeadline),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal(expectedPhase, viewModel.Phase);
        Assert.Equal(expectedHeadline, viewModel.Headline);
        Assert.Equal(expectedTooltip, viewModel.TrayTooltip);
    }

    // CLIENT-027: a screenshot from another day shows its date in the culture's own month-day order.
    [Fact]
    public void FormatShortTime_UsesTheCulturesMonthDayOrder()
    {
        var previous = System.Globalization.CultureInfo.CurrentCulture;
        try
        {
            System.Globalization.CultureInfo.CurrentCulture = new System.Globalization.CultureInfo("en-GB");
            var lastWeek = DateTimeOffset.Now.AddDays(-7);
            var text = SessionViewModel.FormatShortTime(lastWeek.ToUnixTimeMilliseconds());

            Assert.StartsWith($"{lastWeek.ToLocalTime().Day} ", text);
        }
        finally
        {
            System.Globalization.CultureInfo.CurrentCulture = previous;
        }
    }

    // CLIENT-011: Stop Monitoring stops monitoring and the status reads stopped.
    [Fact]
    public async Task StopMonitoringAsync_CallsStopMonitoringAndUpdatesHeadline()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.StopMonitoringAsync();

        Assert.True(fakeClient.StopMonitoringCalled);
        Assert.Equal("Monitoring stopped", viewModel.Headline);
    }

    // CLIENT-006, CLIENT-027: the headline and its sentence for each core headline, with a
    // stopped monitor after paused and before the rest.
    [Theory]
    [InlineData(false, "signed_out", null, null, "signed_out", "Signed out", "Sign in to start monitoring on this device.")]
    [InlineData(true, "paused", 123L, null, "paused", "Monitoring paused", "Monitoring is paused on this device.")]
    [InlineData(true, "stopped", 123L, null, "paused", "Monitoring paused", "Monitoring is paused on this device.")]
    [InlineData(true, "error", 123L, "upload failed", "needs_attention", "Monitoring stopped", "upload failed.")]
    [InlineData(true, "error", null, null, "waiting", "Monitoring stopped", "Monitoring is stopped on this device.")]
    [InlineData(true, "stopped", 123L, null, "active", "Monitoring stopped", "Monitoring is stopped on this device.")]
    [InlineData(true, "running", 123L, null, "needs_attention", "Monitoring needs attention", "Recent screenshot captures failed.")]
    [InlineData(true, "running", null, null, "waiting", "Waiting for the first screenshot", "Virtue is getting ready. The first screenshot is taken within a few minutes.")]
    [InlineData(true, "starting", null, null, "waiting", "Waiting for the first screenshot", "Virtue is getting ready. The first screenshot is taken within a few minutes.")]
    public async Task RefreshAsync_HeadlineAndSentenceFollowTheCoreHeadline(
        bool loggedIn, string monitorState, long? lastScreenshotAtMs, string? lastError, string coreHeadline, string expectedHeadline, string expectedSentence)
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(loggedIn, loggedIn ? "device-1" : null, loggedIn ? "user@example.com" : null, "build-123"),
            MonitorStatus = new MonitorStatusPayload(monitorState, loggedIn, 0, lastScreenshotAtMs, lastError, Headline: coreHeadline),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal(expectedHeadline, viewModel.Headline);
        Assert.Equal(expectedSentence, viewModel.StatusSentence);
    }

    // CLIENT-027: once a screenshot has been taken the headline is active and the sentence gives its time.
    [Fact]
    public async Task RefreshAsync_ActiveSentenceGivesTheLastScreenshotTime()
    {
        const long lastScreenshotAtMs = 1_761_900_000_000;
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, lastScreenshotAtMs, null, Headline: "active"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("Monitoring active", viewModel.Headline);
        Assert.Equal(
            $"Virtue is capturing every screen. Last screenshot at {SessionViewModel.FormatShortTime(lastScreenshotAtMs)}.",
            viewModel.StatusSentence);
    }

    // CLIENT-027: the tray tooltip for needs attention.
    [Fact]
    public async Task RefreshAsync_TrayTooltipSaysNeedsAttentionWhenCapturesFail()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null, Headline: "needs_attention"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal(MonitorPhase.NeedsAttention, viewModel.Phase);
        Assert.Equal("Virtue: monitoring needs attention", viewModel.TrayTooltip);
    }

    // CLIENT-027: before the first status load the headline reads Loading, with its sentence.
    [Fact]
    public void BeforeAnyRefresh_HeadlineReadsLoading()
    {
        var viewModel = new SessionViewModel(new FakeRustInteropClient(), "0.0.5.1234");

        Assert.Equal("Loading...", viewModel.Headline);
        Assert.Equal("Checking your sign-in status...", viewModel.StatusSentence);
    }

    // CLIENT-027: the tray tooltip text for each monitor state; running and starting follow the headline.
    [Theory]
    [InlineData("running", true, 123L, null, "active", "Virtue: monitoring active")]
    [InlineData("starting", true, 123L, null, "active", "Virtue: monitoring active")]
    [InlineData("running", true, null, null, "waiting", "Virtue: waiting for the first screenshot")]
    [InlineData("starting", true, null, null, "waiting", "Virtue: waiting for the first screenshot")]
    [InlineData("stopped", true, null, null, "waiting", "Virtue: monitoring stopped")]
    [InlineData("paused", true, 123L, null, "paused", "Virtue: monitoring paused")]
    [InlineData("error", true, null, "upload failed", "waiting", "Virtue: upload failed")]
    [InlineData("error", true, null, null, "waiting", "Virtue: monitoring stopped")]
    [InlineData("signed_out", false, null, null, "signed_out", "Virtue: sign in required")]
    public async Task RefreshAsync_TrayTooltipReflectsMonitorState(
        string monitorState, bool loggedIn, long? lastScreenshotAtMs, string? lastError, string coreHeadline, string expectedTooltip)
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(loggedIn, loggedIn ? "device-1" : null, loggedIn ? "user@example.com" : null, "build-123"),
            MonitorStatus = new MonitorStatusPayload(monitorState, loggedIn, 0, lastScreenshotAtMs, lastError, Headline: coreHeadline),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal(expectedTooltip, viewModel.TrayTooltip);
    }

    // CLIENT-027: displayed states show underscores as spaces.
    [Fact]
    public async Task RefreshAsync_MonitorStateDisplayReplacesUnderscoresWithSpaces()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(false, null, null, "build-123"),
            MonitorStatus = new MonitorStatusPayload("signed_out", false, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("signed out", viewModel.MonitorStateDisplay);
    }

    // CLIENT-027: once loaded, signed in reads "Yes" and the account is the email.
    [Fact]
    public async Task RefreshAsync_AccountSummaryAndLoggedInTextWhenSignedIn()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("Yes", viewModel.LoggedInText);
        Assert.Equal("user@example.com", viewModel.AccountSummary);
    }

    // CLIENT-027: once loaded, signed out reads "No" and "Not signed in".
    [Fact]
    public async Task RefreshAsync_AccountSummaryAndLoggedInTextWhenSignedOut()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(false, null, null, "build-123"),
            MonitorStatus = new MonitorStatusPayload("signed_out", false, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("No", viewModel.LoggedInText);
        Assert.Equal("Not signed in", viewModel.AccountSummary);
    }

    // CLIENT-027: a signed-in session with no known email never reads "Not signed in".
    [Fact]
    public async Task RefreshAsync_AccountSummaryWhenSignedInWithoutAnEmail()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", null, "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        await viewModel.RefreshAsync();

        Assert.Equal("Signed in", viewModel.AccountSummary);
    }

    // CLIENT-027: the build line without a package version reads "Build unknown" before load.
    [Fact]
    public void BuildLabelText_WithNoWindowsPackageVersion()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient);

        Assert.Equal("Build unknown", viewModel.BuildLabelText);
    }

    // CLIENT-016: a report is sent with its message, contact email and log choice.
    [Fact]
    public async Task SubmitBugReportAsync_ReturnsTrueAndForwardsFieldsOnSuccess()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        var result = await viewModel.SubmitBugReportAsync("Screenshots stopped uploading", "me@example.com", true);

        Assert.True(result);
        Assert.Equal(("Screenshots stopped uploading", "me@example.com", true), fakeClient.LastReportIssue);
        Assert.Null(viewModel.ErrorText);
    }

    // CLIENT-016: Send warns first only when signed out with a blank contact email.
    [Fact]
    public async Task NeedsEmailWarning_OnlyWhenSignedOutWithNoEmail()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "me@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, 123, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        Assert.True(viewModel.NeedsEmailWarning(" "));
        Assert.False(viewModel.NeedsEmailWarning("me@example.com"));

        await viewModel.RefreshAsync();

        Assert.False(viewModel.NeedsEmailWarning(string.Empty));
    }

    // CLIENT-016: a failed report shows the error.
    [Fact]
    public async Task SubmitBugReportAsync_ReturnsFalseAndSetsErrorTextOnFailure()
    {
        var fakeClient = new FakeRustInteropClient
        {
            ReportIssueError = new InvalidOperationException("Too many requests"),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");

        var result = await viewModel.SubmitBugReportAsync("Screenshots stopped uploading", null, false);

        Assert.False(result);
        Assert.Equal("Too many requests", viewModel.ErrorText);
    }

    // CLIENT-008: Test Screenshot requests a capture and reports the uploaded outcome.
    [Fact]
    public async Task ForceCaptureAsync_ReturnsTheOutcomeAndInvokesInteropOnSuccess()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        var result = await viewModel.ForceCaptureAsync();

        Assert.NotNull(result);
        Assert.Equal("uploaded", result!.Outcome);
        Assert.True(fakeClient.ForceScreenshotAndUploadCalled);
        Assert.Null(viewModel.ErrorText);
    }

    // CLIENT-008: Test Screenshot counts down 10 s, once a second, before it captures, then shows it is uploading.
    [Fact]
    public async Task ForceCaptureAsync_CountsDownTenSecondsBeforeCapturing()
    {
        var fakeClient = new FakeRustInteropClient
        {
            ForceScreenshotAndUploadGate = new ManualResetEventSlim(false),
        };
        var waits = new List<(TimeSpan Span, string? Message, bool Captured)>();
        SessionViewModel? viewModel = null;
        viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", span =>
        {
            waits.Add((span, viewModel!.TransitionMessage, fakeClient.ForceScreenshotAndUploadCalled));
            return Task.CompletedTask;
        });

        var capture = viewModel.ForceCaptureAsync();

        var expected = Enumerable.Range(1, 10).Reverse()
            .Select(left => (TimeSpan.FromSeconds(1),
                (string?)(left == 1 ? "Taking screenshot in 1 second..." : $"Taking screenshot in {left} seconds..."),
                false))
            .ToList();
        Assert.Equal(expected, waits);
        Assert.Equal("Screenshot uploading...", viewModel.TransitionMessage);
        Assert.True(viewModel.IsBusy);

        fakeClient.ForceScreenshotAndUploadGate.Set();
        var result = await capture;

        Assert.NotNull(result);
        Assert.True(fakeClient.ForceScreenshotAndUploadCalled);
        Assert.Null(viewModel.TransitionMessage);
    }

    // CLIENT-008: a not-captured outcome and its message are passed through.
    [Fact]
    public async Task ForceCaptureAsync_PassesThroughAnOutcomeThatIsNotAnUpload()
    {
        var fakeClient = new FakeRustInteropClient
        {
            ForceScreenshotAndUploadResult = new("not_captured", "No screenshot was taken."),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        var result = await viewModel.ForceCaptureAsync();

        Assert.NotNull(result);
        Assert.Equal("not_captured", result!.Outcome);
        Assert.Equal("No screenshot was taken.", result.Message);
        Assert.Null(viewModel.ErrorText);
    }

    // CLIENT-008: a failed Test Screenshot request shows "Test screenshot failed: <error>".
    [Fact]
    public async Task ForceCaptureAsync_ReturnsNullAndSetsErrorTextOnFailure()
    {
        var fakeClient = new FakeRustInteropClient
        {
            ForceScreenshotAndUploadError = new CoreErrorException(
                "not_running", "Virtue's background service isn't running. Restart Virtue and try again.", null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);

        var result = await viewModel.ForceCaptureAsync();

        Assert.Null(result);
        Assert.Equal(
            "Test screenshot failed: Virtue's background service isn't running. Restart Virtue and try again.",
            viewModel.ErrorText);
    }

    // CLIENT-027: the tray menu offers Report an Issue (design test).
    [Fact]
    public void TrayMenuController_RoutesReportBugEvent()
    {
        var host = new NullTrayIconHost();
        var controller = new TrayMenuController(host);
        var reportBugRaised = false;

        controller.ReportBugRequested += (_, _) => reportBugRaised = true;

        host.RequestReportBug();

        Assert.True(reportBugRaised);
    }

    // CLIENT-027: where no tray icon can be hosted, the tray has no window handle.
    [Fact]
    public void NullTrayIconHost_HasNoWindowHandle()
    {
        Assert.Equal(IntPtr.Zero, new NullTrayIconHost().WindowHandle);
    }

    // CLIENT-027: the tray exposes its host's window handle (design test).
    [Fact]
    public void TrayMenuController_ForwardsWindowHandleFromHost()
    {
        var host = new FakeTrayIconHost { WindowHandle = new IntPtr(0x1234) };
        var controller = new TrayMenuController(host);

        Assert.Equal(new IntPtr(0x1234), controller.WindowHandle);
    }

    // CLIENT-008: the tray menu offers Test Screenshot (design test).
    [Fact]
    public void TrayMenuController_RoutesForceCaptureEvent()
    {
        var host = new NullTrayIconHost();
        var controller = new TrayMenuController(host);
        var forceCaptureRaised = false;

        controller.ForceCaptureRequested += (_, _) => forceCaptureRaised = true;

        host.RequestForceCapture();

        Assert.True(forceCaptureRaised);
    }

    // CLIENT-008: Test Screenshot calls the native capture (design test, exercises only the test fake).
    [Fact]
    public void ForceScreenshotAndUpload_InvokesInterop()
    {
        var fakeClient = new FakeRustInteropClient();

        fakeClient.ForceScreenshotAndUpload();

        Assert.True(fakeClient.ForceScreenshotAndUploadCalled);
    }

    // CLIENT-027: the tray reports session logoff and system shutdown (CLIENT-012).
    [Fact]
    public void TrayMenuController_RoutesAllSystemEvents()
    {
        var host = new NullTrayIconHost();
        var controller = new TrayMenuController(host);
        var logoffRaised = false;
        var shutdownRaised = false;

        controller.SessionLogoffObserved += (_, _) => logoffRaised = true;
        controller.SystemShutdownObserved += (_, _) => shutdownRaised = true;

        host.RequestSessionLogoff();
        host.RequestSystemShutdown();

        Assert.True(logoffRaised);
        Assert.True(shutdownRaised);
    }

    // CLIENT-027: the periodic refresh does not change the signed-in state.
    [Fact]
    public async Task BackgroundRefreshAsync_DoesNotClearLoggedInState()
    {
        var fakeClient = new FakeRustInteropClient
        {
            SessionStatus = new SessionStatusPayload(true, "device-1", "user@example.com", "build-123"),
            MonitorStatus = new MonitorStatusPayload("running", true, 0, null, null),
        };
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234", NoDelay);
        await viewModel.SignInAsync(createAccount: false);
        Assert.True(viewModel.LoggedIn);

        fakeClient.SessionStatus = fakeClient.SessionStatus with { LoggedIn = false };

        await viewModel.BackgroundRefreshAsync();

        Assert.True(viewModel.LoggedIn);
    }

    /// <summary>Minimal host used to prove <see cref="TrayMenuController"/> forwards its host's HWND.</summary>
    private sealed class FakeTrayIconHost : ITrayIconHost
    {
        public event EventHandler? OpenRequested;
        public event EventHandler? ExitRequested;
        public event EventHandler? ReportBugRequested;
        public event EventHandler? ForceCaptureRequested;
        public event EventHandler? SessionLogoffObserved;
        public event EventHandler? SystemShutdownObserved;

        public IntPtr WindowHandle { get; set; }

        public void Initialize()
        {
            _ = OpenRequested;
            _ = ExitRequested;
            _ = ReportBugRequested;
            _ = ForceCaptureRequested;
            _ = SessionLogoffObserved;
            _ = SystemShutdownObserved;
        }

        public void UpdateToolTip(string toolTip)
        {
        }

        public void ShowBalloonTip(string title, string text)
        {
        }

        public void SetForceCaptureAvailable(bool available)
        {
        }

        public void Dispose()
        {
        }
    }

    // CLIENT-029: the installing state is shown for the staged update and cleared when it is unstaged.
    [Fact]
    public void NotifyUpdateInstalling_FlagsTheNoticeAndIsClearedByUnstaging()
    {
        var fakeClient = new FakeRustInteropClient();
        var viewModel = new SessionViewModel(fakeClient, "0.0.5.1234");
        var changed = new List<string?>();
        viewModel.PropertyChanged += (_, e) => changed.Add(e.PropertyName);

        viewModel.NotifyUpdateStaged();
        viewModel.NotifyUpdateInstalling();

        Assert.True(viewModel.UpdateInstalling);
        Assert.Contains(nameof(SessionViewModel.UpdateInstalling), changed);

        viewModel.NotifyUpdateUnstaged();

        Assert.False(viewModel.UpdateInstalling);
    }

    /// <summary>A delay that doesn't really wait, for tests that don't look at it.</summary>
    private static Task NoDelay(TimeSpan _) => Task.CompletedTask;

    private static CoreErrorException Pending() => new("link_pending", "Not approved yet.", null);

    private static async Task UntilAsync(Func<bool> done)
    {
        for (var i = 0; i < 500 && !done(); i++)
        {
            await Task.Delay(10);
        }
        Assert.True(done());
    }

    private sealed class FakeRustInteropClient : IRustInteropClient
    {
        public SessionStatusPayload SessionStatus { get; set; } = new(false, null, null, "build-unknown");

        public MonitorStatusPayload MonitorStatus { get; set; } = new("stopped", false, 0, null, null);

        public static readonly DeviceLinkPayload Link = new(
            "dlt_0123",
            "WDJB-MJHT",
            "https://app.example.org/link?code=WDJB-MJHT",
            "https://app.example.org/signup?to=%2Flink%3Fcode%3DWDJB-MJHT",
            "https://app.example.org/link",
            1765000006000,
            3);

        public (string DeviceName, string? Server)? LastStartLink { get; private set; }

        public (string DeviceCode, string DeviceName, string? Server)? LastFinishLink { get; private set; }

        public bool StartMonitoringCalled { get; private set; }

        public bool StopMonitoringCalled { get; private set; }

        public bool StopMonitoringFromTrayExitCalled { get; private set; }

        public void Initialize()
        {
        }

        public void StartMonitoring()
        {
            StartMonitoringCalled = true;
        }

        public void StopMonitoring()
        {
            StopMonitoringCalled = true;
            MonitorStatus = MonitorStatus with { State = "stopped" };
        }

        public Exception? StopMonitoringFromTrayExitError { get; set; }

        public void StopMonitoringFromTrayExit()
        {
            if (StopMonitoringFromTrayExitError is not null)
            {
                throw StopMonitoringFromTrayExitError;
            }

            StopMonitoringFromTrayExitCalled = true;
            MonitorStatus = MonitorStatus with { State = "stopped" };
        }

        public bool ResumeMonitoringCalled { get; private set; }

        public bool MonitoringLoopRunning { get; set; } = true;

        public bool IsMonitoringLoopRunning() => MonitoringLoopRunning;

        public void ResumeMonitoring()
        {
            ResumeMonitoringCalled = true;
            MonitorStatus = MonitorStatus with { State = "running", MonitoringStopped = false, MonitoringStoppedAtMs = null, Headline = "active" };
        }

        public SessionStatusPayload GetSessionStatus() => SessionStatus;

        public MonitorStatusPayload GetMonitorStatus() => MonitorStatus;

        public Exception? StartLinkError { get; set; }

        /// <summary>What each <see cref="FinishLink"/> throws, in order, before one succeeds.</summary>
        public Queue<Exception> FinishErrors { get; set; } = new();

        /// <summary>Runs inside a call, to hold it up.</summary>
        public Action? BeforeStartLink { get; set; }

        public Action? BeforeFinishLink { get; set; }

        public DeviceLinkPayload StartLink(string deviceName, string? server = null)
        {
            BeforeStartLink?.Invoke();
            LastStartLink = (deviceName, server);
            return StartLinkError is null ? Link : throw StartLinkError;
        }

        public void FinishLink(string deviceCode, string deviceName, string? server = null)
        {
            LastFinishLink = (deviceCode, deviceName, server);
            BeforeFinishLink?.Invoke();
            if (FinishErrors.TryDequeue(out var error))
            {
                throw error;
            }

            SessionStatus = SessionStatus with { LoggedIn = true, Email = "user@example.com" };
            MonitorStatus = MonitorStatus with { State = "running", LoggedIn = true, LastError = null };
        }

        public void Logout()
        {
            SessionStatus = SessionStatus with { LoggedIn = false };
            MonitorStatus = MonitorStatus with { State = "signed_out", LoggedIn = false, LastError = null, Headline = "signed_out" };
        }

        public (string Message, string? ContactEmail, bool IncludeLogs)? LastReportIssue { get; private set; }

        public Exception? ReportIssueError { get; set; }

        public void ReportIssue(string message, string? contactEmail, bool includeLogs)
        {
            if (ReportIssueError is not null)
            {
                throw ReportIssueError;
            }

            LastReportIssue = (message, contactEmail, includeLogs);
        }

        public bool ForceScreenshotAndUploadCalled { get; private set; }

        public Exception? ForceScreenshotAndUploadError { get; set; }

        public ForceCapturePayload ForceScreenshotAndUploadResult { get; set; } =
            new("uploaded", "Screenshot uploaded. Check the web logs page to view it.");

        /// <summary>When set, the call blocks until the test sets it.</summary>
        public ManualResetEventSlim? ForceScreenshotAndUploadGate { get; set; }

        public ForceCapturePayload ForceScreenshotAndUpload()
        {
            ForceScreenshotAndUploadGate?.Wait(TimeSpan.FromSeconds(10));
            if (ForceScreenshotAndUploadError is not null)
            {
                throw ForceScreenshotAndUploadError;
            }

            ForceScreenshotAndUploadCalled = true;
            return ForceScreenshotAndUploadResult;
        }
    }
}
