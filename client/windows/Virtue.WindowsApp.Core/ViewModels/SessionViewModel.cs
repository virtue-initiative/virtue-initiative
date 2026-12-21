using System.ComponentModel;
using System.Globalization;
using System.Runtime.CompilerServices;
using Virtue.WindowsApp.Core.Infrastructure;
using Virtue.WindowsApp.Core.Interop;

namespace Virtue.WindowsApp.Core.ViewModels;

/// <summary>What the window and tray show, first match wins (CLIENT-006, CLIENT-027).</summary>
public enum MonitorPhase
{
    Loading,
    SignedOut,
    Paused,
    Stopped,
    NeedsAttention,
    Active,
    Waiting,
}

public sealed class SessionViewModel : INotifyPropertyChanged
{
    private readonly IRustInteropClient _interopClient;
    private readonly string _windowsPackageVersion;
    private readonly Func<TimeSpan, Task> _delay;
    private readonly Func<long> _nowMs;
    private string _buildLabel = "unknown";
    private bool _loggedIn;
    private string _accountEmail = string.Empty;
    private string _deviceNameInput = string.Empty;
    private bool _advancedExpanded;
    private string _serverAddressInput = string.Empty;
    private bool _hasHydratedServer;
    private string _monitorState = "loading";
    private string? _monitorError;
    private string? _deviceId;
    private int _pendingRequestCount;
    private long? _lastScreenshotAtMs;
    private MonitorStatusPayload? _monitorStatus;
    private bool _isBusy;
    private bool _hasLoadedStatus;
    private DeviceLinkPayload? _pendingLink;
    private string? _linkPage;
    private string? _linkNote;
    private bool _linkPaused;
    private bool _linkCheckedByUser;
    /// <summary>How many sign-ins have gone through.</summary>
    private int _signIns;
    private TaskCompletionSource _askNow = new();
    private string? _transitionMessage;
    private string? _errorText;
    private bool _updateReady;
    private string? _updateCountdownText;
    private string? _updateCheckStatusText;
    private bool _updateInstalling;
    private bool _isCheckingForUpdates;
    private Task _currentAction = Task.CompletedTask;

    /// <summary>How long Test Screenshot waits before it captures (CLIENT-008).</summary>
    public static readonly TimeSpan TestScreenshotDelay = TimeSpan.FromSeconds(10);

    /// <summary>The countdown line for <paramref name="seconds"/> left (CLIENT-008).</summary>
    public static string TestScreenshotWaitingMessage(int seconds) =>
        seconds == 1 ? "Taking screenshot in 1 second..." : $"Taking screenshot in {seconds} seconds...";

    /// <param name="delay">Waits out a delay; tests pass one that doesn't really wait.</param>
    /// <param name="nowMs">The time now, which tests can set.</param>
    public SessionViewModel(
        IRustInteropClient interopClient,
        string? windowsPackageVersion = null,
        Func<TimeSpan, Task>? delay = null,
        Func<long>? nowMs = null)
    {
        _interopClient = interopClient;
        _delay = delay ?? (span => Task.Delay(span));
        _nowMs = nowMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        _windowsPackageVersion = windowsPackageVersion?.Trim() ?? string.Empty;
        RefreshCommand = new DelegateCommand(RefreshAsync, () => !IsBusy);
        LogoutCommand = new DelegateCommand(LogoutAsync, () => !IsBusy);
    }

    public event PropertyChangedEventHandler? PropertyChanged;

    /// <summary>
    /// Raised every time the update check line is set, even to the same text,
    /// so the window can show each result of a check it started.
    /// </summary>
    public event EventHandler? UpdateCheckReported;

    /// <summary>Raised with the page to open in the browser to sign in (CLIENT-004).</summary>
    public event EventHandler<string>? OpenPageRequested;

    /// <summary>Raised once the user has finished signing in in the browser, so the window can come forward.</summary>
    public event EventHandler? SignedInFromBrowser;

    public DelegateCommand RefreshCommand { get; }

    public DelegateCommand LogoutCommand { get; }

    public string BuildLabel
    {
        get => _buildLabel;
        private set
        {
            if (SetProperty(ref _buildLabel, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(BuildLabelText)));
            }
        }
    }

    public bool LoggedIn
    {
        get => _loggedIn;
        private set
        {
            if (SetProperty(ref _loggedIn, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(LoggedInText)));
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(AccountSummary)));
            }
        }
    }

    public bool HasLoadedStatus
    {
        get => _hasLoadedStatus;
        private set
        {
            if (SetProperty(ref _hasLoadedStatus, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(LoggedInText)));
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(AccountSummary)));
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
            }
        }
    }

    public string AccountEmail
    {
        get => _accountEmail;
        private set
        {
            if (SetProperty(ref _accountEmail, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(AccountSummary)));
            }
        }
    }

    public string BuildLabelText =>
        string.IsNullOrWhiteSpace(_windowsPackageVersion)
            ? $"Build {BuildLabel}"
            : $"Build {BuildLabel} | Windows package {_windowsPackageVersion}";

    public string WindowsPackageVersion => _windowsPackageVersion;

    public string LoggedInText => !HasLoadedStatus ? "Loading..." : (LoggedIn ? "Yes" : "No");

    public string AccountSummary => !HasLoadedStatus
        ? "Loading..."
        : !LoggedIn ? "Not signed in"
        : (string.IsNullOrWhiteSpace(AccountEmail) ? "Signed in" : AccountEmail);

    public string DeviceNameInput
    {
        get => _deviceNameInput;
        set => SetProperty(ref _deviceNameInput, value);
    }

    /// <summary>The default server's web app. A self-hosted server names its own (CLIENT-034).</summary>
    public const string DefaultWebAppUrl = "https://app.virtueinitiative.org";

    /// <summary>
    /// Whether the sign-in form's Advanced section, which holds the "Custom
    /// server URL" box, is open. Closing it clears the box, so a hidden value
    /// never applies (CLIENT-034).
    /// </summary>
    public bool AdvancedExpanded
    {
        get => _advancedExpanded;
        set
        {
            if (SetProperty(ref _advancedExpanded, value) && !value)
            {
                ServerAddressInput = string.Empty;
                ErrorText = null;
            }
        }
    }

    /// <summary>
    /// The "Custom server URL" box, blank for the default server. Starts from
    /// the last sign-in (CLIENT-034).
    /// </summary>
    public string ServerAddressInput
    {
        get => _serverAddressInput;
        set => SetProperty(ref _serverAddressInput, value);
    }

    /// <summary>Whether sign-in goes to a server other than the default (CLIENT-034).</summary>
    public bool HasCustomServer => !string.IsNullOrWhiteSpace(ServerAddressInput);

    /// <summary>
    /// A page of the web app: the self-hosted server's own when the status
    /// names one, otherwise the default (CLIENT-034).
    /// </summary>
    public string WebAppUrl(string path)
    {
        var baseUrl = string.IsNullOrWhiteSpace(MonitorStatus?.WebAppUrl)
            ? DefaultWebAppUrl
            : MonitorStatus!.WebAppUrl!;
        return baseUrl + path;
    }

    /// <summary>
    /// The one state the headline, ring, tray and Status Details all follow
    /// (CLIENT-006, CLIENT-027). The core picks the row (CORE-010); only
    /// loading and a stopped monitor are the app's own, and a monitor that
    /// failed to start reads as stopped. Signed out follows the session,
    /// which a background refresh leaves alone, so a core that reads signed
    /// out before the session does shows as waiting.
    /// </summary>
    public MonitorPhase Phase =>
        MonitorState switch
        {
            "loading" => MonitorPhase.Loading,
            "signed_out" => MonitorPhase.SignedOut,
            _ => CoreHeadline switch
            {
                "paused" => MonitorPhase.Paused,
                _ when MonitorState is "error" or "stopped" => MonitorPhase.Stopped,
                "needs_attention" => MonitorPhase.NeedsAttention,
                "active" => MonitorPhase.Active,
                _ => MonitorPhase.Waiting,
            },
        };

    /// <summary>The window's headline (CLIENT-027).</summary>
    public string Headline =>
        Phase switch
        {
            MonitorPhase.Loading => "Loading...",
            MonitorPhase.SignedOut => "Signed out",
            MonitorPhase.Paused => "Monitoring paused",
            MonitorPhase.Stopped => "Monitoring stopped",
            MonitorPhase.NeedsAttention => "Monitoring needs attention",
            MonitorPhase.Active => "Monitoring active",
            _ => "Waiting for the first screenshot",
        };

    /// <summary>The one sentence under <see cref="Headline"/> (CLIENT-027).</summary>
    public string StatusSentence =>
        Phase switch
        {
            MonitorPhase.Loading => "Checking your sign-in status...",
            MonitorPhase.SignedOut => "Sign in to start monitoring on this device.",
            MonitorPhase.Stopped => string.IsNullOrWhiteSpace(MonitorError)
                ? "Monitoring is stopped on this device."
                : WithTerminalPunctuation(MonitorError!.Trim()),
            MonitorPhase.Paused => MonitorStatus?.MonitoringStoppedAtMs is long since
                ? $"Monitoring has been paused on this device since {FormatShortTime(since)}."
                : "Monitoring is paused on this device.",
            MonitorPhase.NeedsAttention => "Recent screenshot captures failed.",
            MonitorPhase.Active => $"Virtue is capturing every screen. Last screenshot at {FormatShortTime(LastScreenshotAtMs!.Value)}.",
            _ => "Virtue is getting ready. The first screenshot is taken within a few minutes.",
        };

    /// <summary>The local time, with the date in front when it isn't today.</summary>
    public static string FormatShortTime(long unixMs)
    {
        var local = DateTimeOffset.FromUnixTimeMilliseconds(unixMs).ToLocalTime();
        var time = local.ToString("t", CultureInfo.CurrentCulture);
        return local.Date == DateTimeOffset.Now.Date
            ? time
            : $"{local.ToString("M", CultureInfo.CurrentCulture)}, {time}";
    }

    private static string WithTerminalPunctuation(string text) =>
        text.EndsWith('.') || text.EndsWith('!') || text.EndsWith('?') ? text : text + ".";

    public string MonitorState
    {
        get => _monitorState;
        private set
        {
            if (SetProperty(ref _monitorState, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(MonitorStateDisplay)));
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
                RaiseHeadlineChanged();
            }
        }
    }

    public string? MonitorError
    {
        get => _monitorError;
        private set
        {
            if (SetProperty(ref _monitorError, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
                RaiseHeadlineChanged();
            }
        }
    }

    public string? DeviceId
    {
        get => _deviceId;
        private set => SetProperty(ref _deviceId, value);
    }

    public int PendingRequestCount
    {
        get => _pendingRequestCount;
        private set => SetProperty(ref _pendingRequestCount, value);
    }

    public long? LastScreenshotAtMs
    {
        get => _lastScreenshotAtMs;
        private set
        {
            if (SetProperty(ref _lastScreenshotAtMs, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
                RaiseHeadlineChanged();
            }
        }
    }

    /// <summary>
    /// The last full status payload read from the core, which the Status
    /// Details dialog renders. Individual properties above stay for the parts
    /// the main window binds to directly.
    /// </summary>
    public MonitorStatusPayload? MonitorStatus
    {
        get => _monitorStatus;
        private set
        {
            if (SetProperty(ref _monitorStatus, value))
            {
                // The core's headline picks the phase, and the paused
                // sentence names when the pause began.
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
                RaiseHeadlineChanged();
            }
        }
    }

    /// <summary>The core's headline row (CORE-010), empty before the first status load.</summary>
    private string CoreHeadline => MonitorStatus?.Headline ?? string.Empty;

    /// <summary>Whether the user paused monitoring (CORE-033), so Exit has nothing to record.</summary>
    public bool IsPaused => Phase == MonitorPhase.Paused;

    public string MonitorStateDisplay => MonitorState.Replace('_', ' ');

    public string TrayTooltip =>
        BaseTrayTooltip + (_updateReady ? " (update ready)" : string.Empty);

    // Running and starting follow the headline, so the tray never says active
    // while the window still says starting.
    private string BaseTrayTooltip =>
        Phase switch
        {
            MonitorPhase.Loading => "Virtue: loading status",
            MonitorPhase.SignedOut => "Virtue: sign in required",
            MonitorPhase.Stopped => string.IsNullOrWhiteSpace(MonitorError)
                ? "Virtue: monitoring stopped"
                : $"Virtue: {MonitorError}",
            MonitorPhase.Paused => "Virtue: monitoring paused",
            MonitorPhase.NeedsAttention => "Virtue: monitoring needs attention",
            MonitorPhase.Active => "Virtue: monitoring active",
            _ => "Virtue: waiting for the first screenshot",
        };

    /// <summary>
    /// Called once a Store update has finished downloading/staging, so the tray tooltip
    /// reflects it. See <c>Virtue.WindowsApp.Update.StoreUpdateManager</c>.
    /// </summary>
    public void NotifyUpdateStaged()
    {
        if (SetProperty(ref _updateReady, true, nameof(UpdateReady)))
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
        }
    }

    /// <summary>
    /// Called when a staged update stops being staged without the app restarting — the install
    /// was declined, or the Store retracted the update. Without this the notice card would stay
    /// up forever showing a frozen countdown over a button that no longer does anything. The
    /// check loop re-stages on its own backoff, which rebuilds all of this through
    /// <see cref="NotifyUpdateStaged"/>.
    /// </summary>
    public void NotifyUpdateUnstaged()
    {
        UpdateCountdownText = null;
        UpdateInstalling = false;
        if (SetProperty(ref _updateReady, false, nameof(UpdateReady)))
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(TrayTooltip)));
        }
    }

    /// <summary>
    /// Called once the install has actually been started, which ends with the OS terminating
    /// this process and the restart watchdog relaunching it. The notice card says so and its
    /// button goes dead, so the wait doesn't read as the button having done nothing.
    /// </summary>
    public void NotifyUpdateInstalling()
    {
        UpdateInstalling = true;
    }

    public bool UpdateInstalling
    {
        get => _updateInstalling;
        private set => SetProperty(ref _updateInstalling, value);
    }

    public bool UpdateReady => _updateReady;

    /// <summary>
    /// Feedback for the manual "Check for updates" button, rendered beside it. Every check
    /// outcome maps to some text here — an empty line after a click reads as a hang.
    /// </summary>
    public string? UpdateCheckStatusText
    {
        get => _updateCheckStatusText;
        private set => SetProperty(ref _updateCheckStatusText, value);
    }

    /// <summary>True from "Checking for updates..." until that check reports its outcome.</summary>
    public bool IsCheckingForUpdates
    {
        get => _isCheckingForUpdates;
        private set => SetProperty(ref _isCheckingForUpdates, value);
    }

    /// <summary>Sets the update check line (CLIENT-029) and raises <see cref="UpdateCheckReported"/>.</summary>
    public void ReportUpdateCheck(string text, bool checking)
    {
        UpdateCheckStatusText = text;
        IsCheckingForUpdates = checking;
        UpdateCheckReported?.Invoke(this, EventArgs.Empty);
    }

    public string? UpdateCountdownText
    {
        get => _updateCountdownText;
        private set => SetProperty(ref _updateCountdownText, value);
    }

    /// <summary>
    /// Called each time the countdown to the forced Store-update restart deadline is
    /// recomputed, so the in-window notice can show it. See <c>App.EvaluateUpdateRestart</c>.
    /// </summary>
    public void SetUpdateCountdownText(string? text)
    {
        UpdateCountdownText = text;
    }

    public bool IsBusy
    {
        get => _isBusy;
        private set
        {
            if (SetProperty(ref _isBusy, value))
            {
                RefreshCommand.RaiseCanExecuteChanged();
                LogoutCommand.RaiseCanExecuteChanged();
            }
        }
    }

    public string? TransitionMessage
    {
        get => _transitionMessage;
        private set
        {
            if (SetProperty(ref _transitionMessage, value))
            {
                PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsTransitioning)));
            }
        }
    }

    public bool IsTransitioning => !string.IsNullOrEmpty(TransitionMessage);

    public string? ErrorText
    {
        get => _errorText;
        private set => SetProperty(ref _errorText, value);
    }

    public async Task InitializeAsync()
    {
        await RunBusyAsync(async () =>
        {
            _interopClient.Initialize();
            _interopClient.StartMonitoring();
            await RefreshInternalAsync();
        });
    }

    /// <summary>The sign-in waiting for approval in the browser, or null (CLIENT-004).</summary>
    public DeviceLinkPayload? PendingLink
    {
        get => _pendingLink;
        private set => SetProperty(ref _pendingLink, value);
    }

    /// <summary>What the last check found, shown under the code, or null (CLIENT-004).</summary>
    public string? LinkNote
    {
        get => _linkNote;
        private set => SetProperty(ref _linkNote, value);
    }

    /// <summary>Errors went on too long, so only the user's own checks ask (CORE-036).</summary>
    public bool LinkPaused
    {
        get => _linkPaused;
        private set => SetProperty(ref _linkPaused, value);
    }

    /// <summary>What <see cref="TransitionMessage"/> says while a sign-in starts.</summary>
    public const string StartingSignIn = "Opening your browser...";

    /// <summary>
    /// Starts signing in: asks for a link, has its page opened, and waits until the user
    /// approves it there, cancels it, or it fails (CLIENT-004). The wait is not
    /// <see cref="IsBusy"/>, so nothing else has to wait for it.
    /// </summary>
    public async Task SignInAsync(bool createAccount)
    {
        if (PendingLink is not null)
        {
            return;
        }

        var server = HasCustomServer ? ServerAddressInput.Trim() : null;
        var deviceName = string.IsNullOrWhiteSpace(DeviceNameInput)
            ? Environment.MachineName
            : DeviceNameInput.Trim();

        DeviceLinkPayload? link = null;
        var signInsAtStart = _signIns;
        await RunBusyAsync(
            async () => link = await Task.Run(() => _interopClient.StartLink(deviceName, server)),
            StartingSignIn);
        // A cancelled sign-in may have gone through meanwhile. The device is then signed in, so
        // this link has nothing to do.
        if (link is null || _signIns != signInsAtStart)
        {
            return;
        }

        PendingLink = link;
        _linkPage = createAccount ? link.SignupUrl : link.LinkUrl;
        OpenLinkPage();
        await WaitForApprovalAsync(link, deviceName, server);
    }

    /// <summary>Opens the waiting sign-in's page, again if the user closed it.</summary>
    public void OpenLinkPage()
    {
        if (PendingLink is not null && _linkPage is not null)
        {
            OpenPageRequested?.Invoke(this, _linkPage);
        }
    }

    /// <summary>Asks at once whether the link was approved, for when the user comes back to the app.</summary>
    public void CheckLinkNow() => _askNow.TrySetResult();

    /// <summary>Check if approved: asks at once, and says so if the link is still waiting.</summary>
    public void CheckLinkByUser()
    {
        _linkCheckedByUser = true;
        CheckLinkNow();
    }

    /// <summary>Stops waiting and returns to the signed-out view.</summary>
    public void CancelSignIn()
    {
        PendingLink = null;
        CheckLinkNow();
    }

    private async Task WaitForApprovalAsync(DeviceLinkPayload link, string deviceName, string? server)
    {
        var interval = TimeSpan.FromSeconds(Math.Max(1, link.PollIntervalSeconds));
        long? failingSinceMs = null;
        LinkNote = null;
        LinkPaused = false;
        _linkCheckedByUser = false;
        while (true)
        {
            _askNow = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            await (LinkPaused ? _askNow.Task : Task.WhenAny(_delay(interval), _askNow.Task));
            if (PendingLink != link)
            {
                return;
            }

            try
            {
                await Task.Run(() => _interopClient.FinishLink(link.DeviceCode, deviceName, server));
                break;
            }
            catch (Exception ex)
            {
                var now = _nowMs();
                var (step, message) = DeviceLinkWait.Next(ex, now, link.ExpiresAtMs, failingSinceMs);
                // Cancelled while asking: the user no longer waits for an answer.
                if (PendingLink != link)
                {
                    return;
                }
                switch (step)
                {
                    case DeviceLinkWait.Step.KeepWaiting:
                        failingSinceMs = null;
                        if (LinkPaused || _linkCheckedByUser)
                        {
                            LinkNote = _linkCheckedByUser ? DeviceLinkWait.NotApprovedMessage : null;
                        }
                        LinkPaused = false;
                        _linkCheckedByUser = false;
                        continue;
                    case DeviceLinkWait.Step.Retry:
                        failingSinceMs ??= now;
                        continue;
                    case DeviceLinkWait.Step.Pause:
                        LinkPaused = true;
                        LinkNote = message;
                        _linkCheckedByUser = false;
                        continue;
                    default:
                        PendingLink = null;
                        ErrorText = message;
                        return;
                }
            }
        }

        // Even if the user cancelled while asking, the device is signed in now.
        _signIns++;
        PendingLink = null;
        ErrorText = null;
        // The next sign-in starts open only for a custom server (CLIENT-034).
        if (server is null)
        {
            AdvancedExpanded = false;
        }

        // A refresh is ignored while another action runs.
        await WaitForIdleAsync();
        await RefreshAsync();
        SignedInFromBrowser?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>The address the code can be typed at, short enough to copy by hand.</summary>
    public static string ShortAddress(string url) =>
        url.Split("://", 2)[^1];

    /// <summary>CLIENT-040: the reminder to confirm the email, or null when there is nothing to confirm.</summary>
    public string? ConfirmEmailReminder =>
        LoggedIn && MonitorStatus is { EmailUnconfirmed: true }
            ? $"Confirm your email. Open the link we sent to {AccountEmail}."
            : null;

    public async Task LogoutAsync()
    {
        await RunBusyAsync(async () =>
        {
            await Task.Run(() => _interopClient.Logout());
            await RefreshInternalAsync();
        }, "Signing out...");
    }

    /// <summary>
    /// Runs a test screenshot after counting down <see cref="TestScreenshotDelay"/>,
    /// so the user can bring up the screen they want captured, and returns what it
    /// actually did — the interop call only comes back once the resulting
    /// batch has landed or the wait timed out. Null means the call failed;
    /// <see cref="ErrorText"/> says why.
    /// </summary>
    public async Task<ForceCapturePayload?> ForceCaptureAsync()
    {
        ForceCapturePayload? result = null;
        await RunBusyAsync(async () =>
        {
            for (var left = (int)TestScreenshotDelay.TotalSeconds; left > 0; left--)
            {
                TransitionMessage = TestScreenshotWaitingMessage(left);
                await _delay(TimeSpan.FromSeconds(1));
            }

            TransitionMessage = "Screenshot uploading...";
            try
            {
                result = await Task.Run(() => _interopClient.ForceScreenshotAndUpload());
            }
            catch (Exception ex)
            {
                // CLIENT-008: RunBusyAsync shows this message as the error.
                throw new InvalidOperationException($"Test screenshot failed: {ex.Message}", ex);
            }
            await RefreshInternalAsync();
        });
        return result;
    }

    /// <summary>Signed out with no email, no one can reply, so Send warns first (CLIENT-016).</summary>
    public bool NeedsEmailWarning(string? contactEmail) => !LoggedIn && string.IsNullOrWhiteSpace(contactEmail);

    public async Task<bool> SubmitBugReportAsync(string message, string? contactEmail, bool includeLogs)
    {
        var succeeded = false;
        await RunBusyAsync(async () =>
        {
            await Task.Run(() => _interopClient.ReportIssue(message, contactEmail, includeLogs));
            succeeded = true;
        }, "Sending report...");
        return succeeded;
    }

    public async Task RefreshAsync()
    {
        await RunBusyAsync(async () =>
        {
            await RefreshInternalAsync();
        });
    }

    public Task BackgroundRefreshAsync()
    {
        return BackgroundRefreshInternalAsync();
    }

    private Task BackgroundRefreshInternalAsync()
    {
        var monitorStatus = _interopClient.GetMonitorStatus();
        var resolvedMonitorState = ResolveMonitorState(_hasLoadedStatus, _loggedIn, monitorStatus.State);

        MonitorState = resolvedMonitorState;
        MonitorError = _loggedIn ? monitorStatus.LastError : null;
        PendingRequestCount = _loggedIn ? monitorStatus.PendingRequestCount : 0;
        LastScreenshotAtMs = _loggedIn ? monitorStatus.LastScreenshotAtMs : null;
        MonitorStatus = monitorStatus;

        return Task.CompletedTask;
    }

    private Task RefreshInternalAsync()
    {
        var status = _interopClient.GetSessionStatus();
        HasLoadedStatus = true;
        var monitorStatus = _interopClient.GetMonitorStatus();
        var resolvedMonitorState = ResolveMonitorState(_hasLoadedStatus, status.LoggedIn, monitorStatus.State);
        var isSignedIn = status.LoggedIn;

        BuildLabel = status.BuildLabel;
        LoggedIn = isSignedIn;
        DeviceId = isSignedIn ? (status.DeviceId ?? monitorStatus.DeviceId) : null;
        // Only fall back to the daemon's email while signed in — a stale
        // monitor snapshot must not resurrect an email after a sign-out.
        AccountEmail = status.Email ?? (isSignedIn ? monitorStatus.AccountEmail : null) ?? string.Empty;
        MonitorState = resolvedMonitorState;
        MonitorError = isSignedIn ? monitorStatus.LastError : null;
        PendingRequestCount = isSignedIn ? monitorStatus.PendingRequestCount : 0;
        LastScreenshotAtMs = isSignedIn ? monitorStatus.LastScreenshotAtMs : null;
        MonitorStatus = monitorStatus;
        // CLIENT-034: offer the last sign-in's server, once, so a refresh
        // never undoes what the user picked.
        if (!_hasHydratedServer)
        {
            _hasHydratedServer = true;
            ServerAddressInput = status.RememberedServer ?? string.Empty;
            AdvancedExpanded = status.RememberedServer is not null;
        }

        return Task.CompletedTask;
    }

    private static string ResolveMonitorState(bool hasStatus, bool loggedIn, string monitorState)
    {
        if (!hasStatus)
        {
            return "loading";
        }

        if (!loggedIn)
        {
            return "signed_out";
        }

        return monitorState switch
        {
            "signed_out" => "starting",
            _ => monitorState,
        };
    }

    public async Task StopMonitoringAsync()
    {
        await WaitForIdleAsync();
        await RunBusyAsync(async () =>
        {
            await Task.Run(() => _interopClient.StopMonitoring());
            await RefreshInternalAsync();
        });
    }

    /// <summary>
    /// Exit waits for a running action instead of being ignored (CLIENT-027),
    /// so the user stop is always recorded before the app closes. Returns
    /// false, with <see cref="ErrorText"/> saying why, when the stop could
    /// not be recorded; monitoring then keeps running (CLIENT-011), and
    /// <see cref="CanExitAnyway"/> says whether nothing was monitoring anyway.
    /// </summary>
    public async Task<bool> StopMonitoringFromTrayExitAsync()
    {
        await WaitForIdleAsync();
        var stopped = false;
        CanExitAnyway = false;
        await RunBusyAsync(async () =>
        {
            await Task.Run(() => _interopClient.StopMonitoringFromTrayExit());
            stopped = true;
            await RefreshInternalAsync();
        });
        if (!stopped)
        {
            CanExitAnyway = !await Task.Run(() => _interopClient.IsMonitoringLoopRunning());
        }

        return stopped;
    }

    /// <summary>
    /// After a failed <see cref="StopMonitoringFromTrayExitAsync"/>: true when the
    /// monitoring loop was not running, so nothing is monitoring and Exit may go
    /// ahead if the user chooses (CLIENT-011).
    /// </summary>
    public bool CanExitAnyway { get; private set; }

    /// <summary>Resumes monitoring the user paused, without asking (CLIENT-011).</summary>
    public async Task ResumeMonitoringAsync()
    {
        await RunBusyAsync(async () =>
        {
            await Task.Run(() => _interopClient.ResumeMonitoring());
            await RefreshInternalAsync();
        }, "Resuming monitoring...");
    }

    private async Task RunBusyAsync(Func<Task> action, string? transitionMessage = null)
    {
        if (IsBusy)
        {
            return;
        }

        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _currentAction = done.Task;
        try
        {
            IsBusy = true;
            ErrorText = null;
            if (transitionMessage != null)
            {
                TransitionMessage = transitionMessage;
            }
            await action();
        }
        catch (Exception ex)
        {
            ErrorText = ex.Message;
        }
        finally
        {
            TransitionMessage = null;
            IsBusy = false;
            done.SetResult();
        }
    }

    private async Task WaitForIdleAsync()
    {
        while (IsBusy)
        {
            await _currentAction;
        }
    }

    /// <summary>Clears a shown error, for example when the user leaves the screen it belongs to.</summary>
    public void ClearError()
    {
        ErrorText = null;
    }

    private void RaiseHeadlineChanged()
    {
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(Phase)));
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(Headline)));
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(StatusSentence)));
    }

    private bool SetProperty<T>(ref T field, T value, [CallerMemberName] string? propertyName = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value))
        {
            return false;
        }

        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
        return true;
    }
}
