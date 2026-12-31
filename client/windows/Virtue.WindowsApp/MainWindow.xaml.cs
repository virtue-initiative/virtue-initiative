using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Text;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Markup;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Virtue.WindowsApp.Core;
using Virtue.WindowsApp.Core.Infrastructure;
using Virtue.WindowsApp.Core.Interop;
using Virtue.WindowsApp.Core.ViewModels;
using Windows.Graphics;
using Windows.System;
using WinRT.Interop;
using Path = Microsoft.UI.Xaml.Shapes.Path;

namespace Virtue.WindowsApp;

/// <summary>
/// The main window (CLIENT-027): a title bar with the logo, Home with one
/// focus area and a menu button, and the screens the menu opens.
/// </summary>
public sealed partial class MainWindow : Window
{
    private const string WebsiteNavigateUrl = "https://virtueinitiative.org";
    // A custom server's accounts are made on its own website (CLIENT-034),
    // so this only shows for the default server.
    private const string SignUpNavigateUrl = SessionViewModel.DefaultWebAppUrl + "/signup";

    // Short summary; the full list is on the linked help page. Keep both in step
    // with what the monitor actually does (core SPEC CORE-003, CORE-004).
    private static readonly string MonitoringSummary =
        VText.T("windows.monitoring_explainer");
    private const string MonitoringHelpUrl = "https://virtueinitiative.org/help/what-virtue-monitors/windows";

    // Brand tokens (shared-web tokens.css) plus the redesign's status colors.
    private static readonly SolidColorBrush BgBrush = HexBrush("#F4EFE3");
    private static readonly SolidColorBrush SurfaceBrush = HexBrush("#FBF7EA");
    private static readonly SolidColorBrush BgSubtleBrush = HexBrush("#EBE4CE");
    private static readonly SolidColorBrush BorderBrushToken = HexBrush("#D9D1BC");
    private static readonly SolidColorBrush BorderHoverBrush = HexBrush("#C9C0A8");
    private static readonly SolidColorBrush TextBrush = HexBrush("#1B1A16");
    private static readonly SolidColorBrush TextMutedBrush = HexBrush("#6A6655");
    private static readonly SolidColorBrush AccentBrush = HexBrush("#1E3A2E");
    private static readonly SolidColorBrush AccentHoverBrush = HexBrush("#2C4D3E");
    private static readonly SolidColorBrush AccentPressedBrush = HexBrush("#163026");
    private static readonly SolidColorBrush LogoBrush = HexBrush("#163026");
    private static readonly SolidColorBrush LinkBrush = HexBrush("#B34300");
    private static readonly SolidColorBrush GoodBrush = HexBrush("#2F7D4F");
    private static readonly SolidColorBrush BadBrush = HexBrush("#C0392B");
    private static readonly SolidColorBrush BadHoverBrush = HexBrush("#A93226");
    private static readonly SolidColorBrush WarnBrush = HexBrush("#A67F3D");
    private static readonly SolidColorBrush NeutralBrush = HexBrush("#A8A290");
    private static readonly SolidColorBrush OnAccentBrush = new(Colors.White);
    private static readonly SolidColorBrush ToastBrush = HexBrush("#1B1A16");
    // Announcement backgrounds (CLIENT-033), the same on every platform.
    private static readonly SolidColorBrush AnnouncementWarningBrush = HexBrush("#C2410C");
    private static readonly SolidColorBrush AnnouncementUrgentBrush = HexBrush("#B91C1C");

    private enum Screen
    {
        Home,
        Details,
        Monitors,
        Report,
        Licenses,
    }

    private enum StatusKind
    {
        Good,
        Warn,
        Bad,
        Neutral,
    }

    private readonly AppWindow _appWindow;
    private Screen _screen = Screen.Home;
    private bool _allowClose;
    private bool _showAdvanced;
    private bool _detailsRenderQueued;
    private int _detailsColumns;
    private bool _reportDraftOpen;
    private string? _reportValidationError;
    private bool _syncQueued;

    // A failure shows on the screen its action started from (CLIENT-027),
    // even if the user has moved on while it ran.
    private Screen _actionScreen = Screen.Home;
    private Screen _errorScreen = Screen.Home;

    // The menu closes on Check for Updates, so its result is also shown as a
    // toast (CLIENT-027) while this is set.
    private bool _watchingUpdateCheck;
    private string? _updateNotice;
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? _updateNoticeTimer;

    // Only one ContentDialog may be open at a time; a second ShowAsync throws.
    private readonly SemaphoreSlim _dialogGate = new(1, 1);

    // Title bar.
    private readonly Grid _dragRegion = new();
    private readonly HyperlinkButton _brandLink = new();
    private readonly Button _backButton = CreateIconButton("\uE72B", VText.T("windows.back"), 36, 32);
    private readonly StackPanel _backTitle = new() { Orientation = Orientation.Horizontal, Spacing = 4 };
    private readonly TextBlock _screenTitle = new();

    // Content shared by every screen.
    private readonly Grid _screenHost = new();
    private readonly InfoBar _updateInfoBar = new();
    private readonly Button _restartNowButton = new() { Content = VText.T("windows.restart_to_update") };
    private readonly Border _toast = new();
    private readonly TextBlock _toastText = new();

    // Home.
    private readonly Grid _homeView = new();
    private readonly Button _menuButton = new();
    private readonly StackPanel _signInPanel = new();
    private readonly StackPanel _statusPanel = new();
    private readonly Border _ring = new();
    private readonly TextBlock _headline = new();
    private readonly TextBlock _sentence = new();
    private readonly Button _partnersButton = CreatePrimaryButton(string.Empty);
    private readonly Button _reportFromHomeButton = CreatePrimaryButton(VText.T("windows.report_an_issue"));
    private readonly Button _stopButton = CreateSecondaryButton(VText.T("windows.stop_monitoring"));
    private readonly Button _resumeButton = CreatePrimaryButton(VText.T("windows.resume_monitoring"));
    private readonly InfoBar _homeError = CreateErrorBar();
    private readonly Border _announcementHost = new();
    private AnnouncementPayload? _shownAnnouncement;
    private readonly TextBlock _signInError = CreateSignInError();
    private readonly TextBox _emailTextBox = new();
    private readonly PasswordBox _passwordBox = new();
    private readonly TextBox _deviceNameTextBox = new();
    private readonly TextBox _serverAddressTextBox = new();
    private readonly SyncedInput _emailInput;
    private readonly SyncedInput _passwordInput;
    private readonly SyncedInput _deviceNameInput;
    private readonly SyncedInput _serverAddressInput;
    private readonly AccordionButton _signInAdvancedToggle = new();
    private readonly FontIcon _signInAdvancedChevron = new() { FontSize = 11, Foreground = TextMutedBrush };
    private HyperlinkButton? _signUpLink;
    private readonly Button _signInButton = CreatePrimaryButton(VText.T("windows.sign_in_button"));
    private string? _ringKey;

    // Sub-screens. Status Details is built once and updated in place, so the
    // 5 s refresh keeps focus and text selection.
    private readonly ScrollViewer _detailsView = new();
    private readonly StackPanel _detailsContent = new() { Padding = new Thickness(28, 24, 28, 36) };
    private readonly InfoBar _detailsError = CreateErrorBar();
    private readonly Ellipse _summaryDot = CreateDot(StatusKind.Neutral, 14);
    private readonly TextBlock _summaryHeadline = new();
    private readonly TextBlock _summarySentence = new();
    private readonly Grid _sectionsGrid = new() { ColumnSpacing = 24, RowSpacing = 28, Margin = new Thickness(0, 0, 0, 28) };
    private readonly List<FrameworkElement> _sections = new();
    private readonly RowGroup _screenshotsGroup = new();
    private readonly RowGroup _accountGroup = new();
    private readonly RowGroup _problemsGroup = new();
    private readonly RowGroup _advancedGroup = new();
    private readonly AccordionButton _advancedToggle = new();
    private readonly FontIcon _advancedChevron = new() { FontSize = 11, Foreground = TextMutedBrush };
    private readonly Button _openLogFolderButton = CreateSecondaryButton(VText.T("windows.open_log_folder"));
    private readonly ScrollViewer _monitorsView = new();
    private readonly ScrollViewer _reportView = new();
    private readonly Grid _licensesView = new();
    private readonly ItemsRepeater _licensesList = new();
    private bool _licensesLoaded;
    private readonly TextBox _reportMessageBox = new();
    private readonly TextBox _reportEmailBox = new();
    private readonly CheckBox _reportLogsCheckBox = new();
    private readonly InfoBar _reportError = CreateErrorBar();
    private readonly Button _sendReportButton = CreatePrimaryButton(VText.T("windows.send_report"));

    public MainWindow(SessionViewModel viewModel)
    {
        ViewModel = viewModel;
        Title = VText.T("windows.app_name");

        _emailInput = new SyncedInput(
            () => ViewModel.EmailInput,
            value => ViewModel.EmailInput = value,
            () => _emailTextBox.Text,
            value => _emailTextBox.Text = value);
        _passwordInput = new SyncedInput(
            () => ViewModel.PasswordInput,
            value => ViewModel.PasswordInput = value,
            () => _passwordBox.Password,
            value => _passwordBox.Password = value);
        _deviceNameInput = new SyncedInput(
            () => ViewModel.DeviceNameInput,
            value => ViewModel.DeviceNameInput = value,
            () => _deviceNameTextBox.Text,
            value => _deviceNameTextBox.Text = value);
        _serverAddressInput = new SyncedInput(
            () => ViewModel.ServerAddressInput,
            value => ViewModel.ServerAddressInput = value,
            () => _serverAddressTextBox.Text,
            value => _serverAddressTextBox.Text = value);
        _appWindow = ResolveAppWindow();
        Content = BuildContent();
        ConfigureTitleBar();
        ViewModel.PropertyChanged += ViewModelOnPropertyChanged;
        ViewModel.UpdateCheckReported += (_, _) => ShowUpdateNotice();
        _appWindow.Closing += AppWindowOnClosing;
        SetInitialBounds();
        SetWindowIcon();
        Navigate(Screen.Home);
        SyncFromViewModel();
        IsVisibleToUser = true;
    }

    public SessionViewModel ViewModel { get; }

    public bool IsVisibleToUser { get; private set; }

    /// <summary>
    /// Raised at the end of <see cref="HideToTray"/>, i.e. every time the window transitions
    /// to hidden — the X-button close, the tray-Exit confirmation's cancel-path re-hide, and
    /// the update flow's own hide all funnel through here uniformly. Lets
    /// <c>App.EvaluateUpdateRestart</c> react the instant the window closes instead of waiting
    /// for the next countdown tick.
    /// </summary>
    public event EventHandler? Hidden;

    /// <summary>Raised by the in-window update notice's "Restart now to update" button.</summary>
    public event EventHandler? CloseNowAndUpdateRequested;

    /// <summary>
    /// Raised by the window menu's "Check for Updates" item. Its only effect is to
    /// short-circuit the update check's 4-hour cadence — see
    /// <c>StoreUpdateManager.RequestCheckNow</c>.
    /// </summary>
    public event EventHandler? CheckForUpdatesRequested;

    public void HideToTray()
    {
        var windowHandle = WindowNative.GetWindowHandle(this);
        ShowWindow(windowHandle, ShowWindowCommands.Hide);
        IsVisibleToUser = false;
        Hidden?.Invoke(this, EventArgs.Empty);
    }

    public void ShowFromTray()
    {
        var windowHandle = WindowNative.GetWindowHandle(this);
        ShowWindow(windowHandle, ShowWindowCommands.Restore);
        Activate();
        SetForegroundWindow(windowHandle);
        IsVisibleToUser = true;
    }

    public void PrepareForExit()
    {
        _allowClose = true;
    }

    /// <summary>Opens Report an Issue in the window (the tray's Report an Issue, CLIENT-027).</summary>
    public void ShowReportIssue()
    {
        Navigate(Screen.Report);
    }

    // ---- Layout ------------------------------------------------------------

    private UIElement BuildContent()
    {
        var root = new Grid { Background = BgBrush, RequestedTheme = ElementTheme.Light };
        // WinUI would focus the first tab stop, the logo link, and draw its
        // keyboard focus ring as the window opens. Start on the content instead.
        root.Loaded += (_, _) => FocusScreen(FocusState.Pointer);
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var titleBar = BuildTitleBar();
        Grid.SetRow(titleBar, 0);
        root.Children.Add(titleBar);

        var body = new Grid();
        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        body.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        Grid.SetRow(body, 1);
        root.Children.Add(body);

        _restartNowButton.Click += (_, _) => CloseNowAndUpdateRequested?.Invoke(this, EventArgs.Empty);
        _updateInfoBar.Title = VText.T("windows.update_ready");
        _updateInfoBar.Severity = InfoBarSeverity.Informational;
        _updateInfoBar.IsClosable = false;
        _updateInfoBar.ActionButton = _restartNowButton;
        _updateInfoBar.Margin = new Thickness(16, 12, 16, 0);
        Grid.SetRow(_updateInfoBar, 0);
        body.Children.Add(_updateInfoBar);

        _screenHost.Children.Add(BuildHome());
        _screenHost.Children.Add(BuildDetails());
        _screenHost.Children.Add(BuildMonitors());
        _screenHost.Children.Add(BuildReport());
        _screenHost.Children.Add(BuildLicenses());
        Grid.SetRow(_screenHost, 1);
        body.Children.Add(_screenHost);

        _toastText.Foreground = OnAccentBrush;
        _toastText.FontSize = 13;
        _toast.Child = _toastText;
        _toast.Background = ToastBrush;
        _toast.CornerRadius = new CornerRadius(6);
        _toast.Padding = new Thickness(16, 8, 16, 8);
        _toast.HorizontalAlignment = HorizontalAlignment.Center;
        _toast.VerticalAlignment = VerticalAlignment.Bottom;
        _toast.Margin = new Thickness(0, 0, 0, 20);
        _toast.IsHitTestVisible = false;
        AutomationProperties.SetLiveSetting(_toastText, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Polite);
        Grid.SetRow(_toast, 1);
        body.Children.Add(_toast);

        return root;
    }

    /// <summary>
    /// The custom title bar: the logo link on Home, or a back button and the
    /// screen title elsewhere. Only <see cref="_dragRegion"/> drags the window,
    /// so the link and back button stay clickable.
    /// </summary>
    private FrameworkElement BuildTitleBar()
    {
        var bar = new Grid
        {
            Height = 48,
            Background = SurfaceBrush,
            BorderBrush = BorderBrushToken,
            BorderThickness = new Thickness(0, 0, 0, 1),
        };
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var brand = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        brand.Children.Add(CreateLogo(20));
        brand.Children.Add(new TextBlock
        {
            Text = VText.T("windows.brand_name"),
            FontSize = 13,
            FontWeight = FontWeights.SemiBold,
            Foreground = TextBrush,
            VerticalAlignment = VerticalAlignment.Center,
        });
        _brandLink.Content = brand;
        _brandLink.NavigateUri = new Uri(WebsiteNavigateUrl);
        _brandLink.Padding = new Thickness(6, 4, 8, 4);
        _brandLink.Margin = new Thickness(8, 0, 0, 0);
        _brandLink.VerticalAlignment = VerticalAlignment.Center;
        _brandLink.Resources["HyperlinkButtonBackgroundPointerOver"] = BgSubtleBrush;
        _brandLink.Resources["HyperlinkButtonBackgroundPressed"] = BorderBrushToken;
        AutomationProperties.SetName(_brandLink, VText.T("windows.website_link_name"));
        ToolTipService.SetToolTip(_brandLink, "virtueinitiative.org");

        _backButton.Click += (_, _) => Navigate(Screen.Home);
        _backButton.KeyboardAccelerators.Add(new KeyboardAccelerator { Key = VirtualKey.Left, Modifiers = VirtualKeyModifiers.Menu });
        _backButton.KeyboardAccelerators.Add(new KeyboardAccelerator { Key = VirtualKey.GoBack });
        _screenTitle.FontSize = 13;
        _screenTitle.FontWeight = FontWeights.SemiBold;
        _screenTitle.Foreground = TextBrush;
        _screenTitle.VerticalAlignment = VerticalAlignment.Center;
        _backTitle.Margin = new Thickness(6, 0, 0, 0);
        _backTitle.VerticalAlignment = VerticalAlignment.Center;
        _backTitle.Children.Add(_backButton);
        _backTitle.Children.Add(_screenTitle);

        var left = new Grid();
        left.Children.Add(_brandLink);
        left.Children.Add(_backTitle);
        Grid.SetColumn(left, 0);
        bar.Children.Add(left);

        // Transparent so it receives the pointer, which is what makes it draggable.
        _dragRegion.Background = new SolidColorBrush(Colors.Transparent);
        Grid.SetColumn(_dragRegion, 1);
        bar.Children.Add(_dragRegion);
        return bar;
    }

    private void ConfigureTitleBar()
    {
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(_dragRegion);
        var titleBar = _appWindow.TitleBar;
        titleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        titleBar.ButtonBackgroundColor = Colors.Transparent;
        titleBar.ButtonInactiveBackgroundColor = Colors.Transparent;
        titleBar.ButtonForegroundColor = TextBrush.Color;
        titleBar.ButtonInactiveForegroundColor = TextMutedBrush.Color;
        titleBar.ButtonHoverBackgroundColor = BgSubtleBrush.Color;
        titleBar.ButtonHoverForegroundColor = TextBrush.Color;
        titleBar.ButtonPressedBackgroundColor = BorderBrushToken.Color;
        titleBar.ButtonPressedForegroundColor = TextBrush.Color;
    }

    private UIElement BuildHome()
    {
        _homeView.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        _homeView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var menuIcon = new FontIcon { Glyph = "", FontSize = 16, Foreground = TextBrush };
        _menuButton.Content = menuIcon;
        StyleIconButton(_menuButton, 40, 36);
        _menuButton.HorizontalAlignment = HorizontalAlignment.Right;
        _menuButton.Margin = new Thickness(0, 10, 14, 0);
        AutomationProperties.SetName(_menuButton, VText.T("windows.menu"));
        ToolTipService.SetToolTip(_menuButton, VText.T("windows.menu"));
        var menu = new MenuFlyout { Placement = FlyoutPlacementMode.BottomEdgeAlignedRight };
        menu.MenuFlyoutPresenterStyle = CreateMenuPresenterStyle();
        menu.Opening += (_, _) => FillMenu(menu);
        _menuButton.Flyout = menu;
        Grid.SetRow(_menuButton, 0);
        _homeView.Children.Add(_menuButton);

        var focus = new Grid { Padding = new Thickness(24, 4, 24, 40) };
        focus.Children.Add(BuildSignInPanel());
        focus.Children.Add(BuildStatusPanel());

        var scroll = new ScrollViewer { Content = focus, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        // Lets the status panel center vertically while still scrolling when
        // the window is too short for it.
        scroll.SizeChanged += (_, e) => focus.MinHeight = e.NewSize.Height;
        Grid.SetRow(scroll, 1);
        _homeView.Children.Add(scroll);
        return _homeView;
    }

    private UIElement BuildSignInPanel()
    {
        _signInPanel.Spacing = 12;
        _signInPanel.MaxWidth = 400;
        _signInPanel.VerticalAlignment = VerticalAlignment.Top;

        _signInPanel.Children.Add(new TextBlock
        {
            Text = VText.T("windows.sign_in_heading"),
            FontSize = 28,
            FontWeight = FontWeights.SemiBold,
            Foreground = TextBrush,
        });
        _signInPanel.Children.Add(new TextBlock
        {
            Text = VText.T("windows.sign_in_intro"),
            FontSize = 14,
            Foreground = TextMutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, -4, 0, 4),
        });

        _emailTextBox.PlaceholderText = VText.T("windows.email");
        _emailTextBox.InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.EmailSmtpAddress) } };
        _emailTextBox.TextChanged += (_, _) =>
        {
            _emailInput.BoxChanged();
            ClearStaleError();
        };
        AutomationProperties.SetName(_emailTextBox, VText.T("windows.email"));
        StyleInput(_emailTextBox);
        _signInPanel.Children.Add(_emailTextBox);

        _signInPanel.Children.Add(BuildPasswordField());

        _deviceNameTextBox.PlaceholderText = VText.T("windows.device_name_placeholder", ("name", Environment.MachineName));
        _deviceNameTextBox.TextChanged += (_, _) => _deviceNameInput.BoxChanged();
        AutomationProperties.SetName(_deviceNameTextBox, VText.T("windows.device_name"));
        StyleInput(_deviceNameTextBox);
        _signInPanel.Children.Add(_deviceNameTextBox);

        // CLIENT-034: the server is chosen here and nowhere else, so it can
        // only change by signing out first. It sits under Advanced so most
        // users never see it.
        var advancedLabel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        advancedLabel.Children.Add(new TextBlock { Text = VText.T("windows.advanced"), FontSize = 14, Foreground = TextMutedBrush });
        advancedLabel.Children.Add(_signInAdvancedChevron);
        AutomationProperties.SetName(_signInAdvancedToggle, VText.T("windows.advanced"));
        _signInAdvancedToggle.Content = advancedLabel;
        _signInAdvancedToggle.Padding = new Thickness(4, 6, 6, 6);
        StyleQuietButton(_signInAdvancedToggle);
        _signInAdvancedToggle.Click += (_, _) => ViewModel.AdvancedExpanded = !ViewModel.AdvancedExpanded;
        _signInPanel.Children.Add(_signInAdvancedToggle);

        _serverAddressTextBox.PlaceholderText = VText.T("windows.custom_server_url");
        _serverAddressTextBox.InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.Url) } };
        _serverAddressTextBox.TextChanged += (_, _) =>
        {
            _serverAddressInput.BoxChanged();
            ClearStaleError();
        };
        AutomationProperties.SetName(_serverAddressTextBox, VText.T("windows.custom_server_url"));
        StyleInput(_serverAddressTextBox);
        _signInPanel.Children.Add(_serverAddressTextBox);

        foreach (var input in new Control[] { _emailTextBox, _passwordBox, _deviceNameTextBox, _serverAddressTextBox })
        {
            input.KeyDown += async (_, e) =>
            {
                if (e.Key == VirtualKey.Enter)
                {
                    e.Handled = true;
                    await ViewModel.LoginAsync();
                }
            };
        }

        _signInButton.HorizontalAlignment = HorizontalAlignment.Stretch;
        _signInButton.Margin = new Thickness(0, 4, 0, 0);
        _signInButton.Click += async (_, _) => await ViewModel.LoginAsync();
        _signInPanel.Children.Add(_signInButton);
        // CLIENT-004: the error sits directly below the button, as plain red text.
        _signInPanel.Children.Add(_signInError);

        var signUpLink = CreateLink(VText.T("windows.sign_up_link"), SignUpNavigateUrl);
        signUpLink.HorizontalAlignment = HorizontalAlignment.Center;
        _signUpLink = signUpLink;
        _signInPanel.Children.Add(signUpLink);
        return _signInPanel;
    }

    /// <summary>
    /// The password box with an eye button drawn inside it. `Peek` would draw
    /// WinUI's own reveal button, but only while the box has focus, so the
    /// reveal is driven from this button instead.
    /// </summary>
    private UIElement BuildPasswordField()
    {
        var field = new Grid();
        _passwordBox.PlaceholderText = VText.T("windows.password");
        _passwordBox.PasswordRevealMode = PasswordRevealMode.Hidden;
        _passwordBox.PasswordChanged += (_, _) =>
        {
            _passwordInput.BoxChanged();
            ClearStaleError();
        };
        AutomationProperties.SetName(_passwordBox, VText.T("windows.password"));
        StyleInput(_passwordBox);
        _passwordBox.Padding = new Thickness(10, 6, 44, 6);
        field.Children.Add(_passwordBox);

        var revealIcon = new FontIcon { Glyph = "", FontSize = 14, Foreground = TextMutedBrush };
        var revealButton = new Button { Content = revealIcon };
        StyleIconButton(revealButton, 34, 28);
        revealButton.HorizontalAlignment = HorizontalAlignment.Right;
        revealButton.VerticalAlignment = VerticalAlignment.Center;
        revealButton.Margin = new Thickness(0, 0, 4, 0);
        revealButton.IsTabStop = true;
        AutomationProperties.SetName(revealButton, VText.T("windows.show_password"));
        ToolTipService.SetToolTip(revealButton, VText.T("windows.show_password"));
        revealButton.Click += (_, _) =>
        {
            var reveal = _passwordBox.PasswordRevealMode != PasswordRevealMode.Visible;
            _passwordBox.PasswordRevealMode = reveal ? PasswordRevealMode.Visible : PasswordRevealMode.Hidden;
            revealIcon.Glyph = reveal ? "" : "";
            var label = reveal ? VText.T("windows.hide_password") : VText.T("windows.show_password");
            AutomationProperties.SetName(revealButton, label);
            ToolTipService.SetToolTip(revealButton, label);
        };
        field.Children.Add(revealButton);
        return field;
    }

    private UIElement BuildStatusPanel()
    {
        _statusPanel.Spacing = 14;
        _statusPanel.MaxWidth = 400;
        _statusPanel.VerticalAlignment = VerticalAlignment.Center;
        _statusPanel.HorizontalAlignment = HorizontalAlignment.Center;

        _ring.Width = 112;
        _ring.Height = 112;
        _ring.CornerRadius = new CornerRadius(56);
        _ring.BorderThickness = new Thickness(6);
        _ring.Background = SurfaceBrush;
        _ring.HorizontalAlignment = HorizontalAlignment.Center;
        _ring.Margin = new Thickness(0, 0, 0, 4);
        _statusPanel.Children.Add(_ring);

        _headline.FontSize = 28;
        _headline.FontWeight = FontWeights.SemiBold;
        _headline.Foreground = TextBrush;
        _headline.TextAlignment = TextAlignment.Center;
        _headline.TextWrapping = TextWrapping.Wrap;
        _headline.HorizontalAlignment = HorizontalAlignment.Center;
        AutomationProperties.SetHeadingLevel(_headline, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level1);
        _statusPanel.Children.Add(_headline);

        _sentence.FontSize = 14;
        _sentence.Foreground = TextMutedBrush;
        _sentence.TextAlignment = TextAlignment.Center;
        _sentence.TextWrapping = TextWrapping.Wrap;
        _sentence.MaxWidth = 320;
        _sentence.HorizontalAlignment = HorizontalAlignment.Center;
        _statusPanel.Children.Add(_sentence);

        // Partners are managed in the web app, not from this client.
        _partnersButton.Click += (_, _) => OpenInBrowser(ViewModel.WebAppUrl("/partners"));
        _reportFromHomeButton.Click += (_, _) => Navigate(Screen.Report);
        // CLIENT-011: resumes without asking; an error shows in the home error bar.
        _resumeButton.Click += async (_, _) => await ViewModel.ResumeMonitoringAsync();
        _stopButton.Click += async (_, _) =>
        {
            if (Application.Current is App app)
            {
                await app.RequestResidentShutdownAsync();
            }
        };

        var actions = new StackPanel { Spacing = 10, Width = 280, Margin = new Thickness(0, 10, 0, 0) };
        foreach (var button in new[] { _resumeButton, _partnersButton, _reportFromHomeButton, _stopButton })
        {
            button.HorizontalAlignment = HorizontalAlignment.Stretch;
            actions.Children.Add(button);
        }
        _statusPanel.Children.Add(actions);

        // CLIENT-033: below the main actions.
        _announcementHost.Width = 280;
        _announcementHost.Margin = new Thickness(0, 6, 0, 0);
        _announcementHost.Visibility = Visibility.Collapsed;
        _statusPanel.Children.Add(_announcementHost);

        _homeError.Margin = new Thickness(0, 6, 0, 0);
        _homeError.Width = 320;
        _statusPanel.Children.Add(_homeError);
        return _statusPanel;
    }

    private void FillMenu(MenuFlyout menu)
    {
        menu.Items.Clear();
        if (ViewModel.LoggedIn)
        {
            var test = CreateMenuItem(VText.T("windows.test_screenshot"), "");
            test.IsEnabled = !ViewModel.IsBusy;
            test.Click += async (_, _) => await ForceCaptureAsync();
            menu.Items.Add(test);
            menu.Items.Add(new MenuFlyoutSeparator());
        }

        var details = CreateMenuItem(VText.T("windows.status_details"), "");
        details.Click += (_, _) => Navigate(Screen.Details);
        menu.Items.Add(details);

        var monitors = CreateMenuItem(VText.T("windows.what_virtue_monitors"), "");
        monitors.Click += (_, _) => Navigate(Screen.Monitors);
        menu.Items.Add(monitors);

        var report = CreateMenuItem(VText.T("windows.report_an_issue"), "");
        report.Click += (_, _) => Navigate(Screen.Report);
        menu.Items.Add(report);

        var licenses = CreateMenuItem(VText.T("windows.licenses"), "\uE7C3");
        licenses.Click += (_, _) => Navigate(Screen.Licenses);
        menu.Items.Add(licenses);

        var updates = CreateMenuItem(VText.T("windows.check_for_updates"), "");
        updates.Click += (_, _) =>
        {
            _watchingUpdateCheck = true;
            CheckForUpdatesRequested?.Invoke(this, EventArgs.Empty);
        };
        menu.Items.Add(updates);

        if (ViewModel.LoggedIn)
        {
            menu.Items.Add(new MenuFlyoutSeparator());
            var signOut = CreateMenuItem(VText.T("windows.sign_out"), "");
            signOut.Foreground = BadBrush;
            signOut.Resources["MenuFlyoutItemForeground"] = BadBrush;
            signOut.Resources["MenuFlyoutItemForegroundPointerOver"] = BadBrush;
            signOut.Resources["MenuFlyoutItemForegroundPressed"] = BadBrush;
            if (signOut.Icon is FontIcon icon)
            {
                icon.Foreground = BadBrush;
            }
            signOut.IsEnabled = !ViewModel.IsBusy;
            signOut.Click += async (_, _) =>
            {
                if (await ShowLogoutConfirmationAsync())
                {
                    await ViewModel.LogoutAsync();
                }
            };
            menu.Items.Add(signOut);
        }

        menu.Items.Add(new MenuFlyoutSeparator());
        menu.Items.Add(CreateMenuNote(ViewModel.BuildLabelText));
        if (!string.IsNullOrWhiteSpace(ViewModel.UpdateCheckStatusText))
        {
            menu.Items.Add(CreateMenuNote(ViewModel.UpdateCheckStatusText!));
        }
    }

    private UIElement BuildMonitors()
    {
        var card = new StackPanel { Spacing = 10 };
        card.Children.Add(new TextBlock
        {
            Text = MonitoringSummary,
            TextWrapping = TextWrapping.Wrap,
            FontSize = 14,
            Foreground = TextBrush,
            LineHeight = 21,
        });
        card.Children.Add(CreateLink(VText.T("windows.learn_more"), MonitoringHelpUrl));

        _monitorsView.Content = CreateColumn(CreateCard(card));
        _monitorsView.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
        return _monitorsView;
    }

    // The third party notices (CLIENT-038), as read-only, selectable text. The
    // file is too long for one text box to draw all of it, so it goes in a
    // virtualized list of blocks, filled on first open.
    private UIElement BuildLicenses()
    {
        _licensesList.Layout = new StackLayout();
        _licensesList.ItemTemplate = (DataTemplate)XamlReader.Load(
            "<DataTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'>" +
            "<TextBlock Text='{Binding}' IsTextSelectionEnabled='True' TextWrapping='Wrap' " +
            "FontFamily='Consolas' FontSize='13' />" +
            "</DataTemplate>");
        var scroll = new ScrollViewer
        {
            Content = _licensesList,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Padding = new Thickness(0, 0, 12, 0),
        };
        AutomationProperties.SetName(scroll, VText.T("windows.licenses"));
        _licensesView.Children.Add(new Border
        {
            Child = scroll,
            Margin = new Thickness(16, 12, 16, 16),
            Padding = new Thickness(12),
            Background = SurfaceBrush,
            BorderBrush = BorderBrushToken,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
        });
        return _licensesView;
    }

    private UIElement BuildReport()
    {
        var column = new StackPanel { Spacing = 12 };

        _reportMessageBox.PlaceholderText = VText.T("windows.describe_issue");
        _reportMessageBox.AcceptsReturn = true;
        _reportMessageBox.TextWrapping = TextWrapping.Wrap;
        _reportMessageBox.Height = 140;
        AutomationProperties.SetName(_reportMessageBox, VText.T("windows.describe_issue"));
        StyleInput(_reportMessageBox);
        column.Children.Add(_reportMessageBox);

        _reportEmailBox.PlaceholderText = VText.T("windows.contact_email_optional");
        _reportEmailBox.InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.EmailSmtpAddress) } };
        AutomationProperties.SetName(_reportEmailBox, VText.T("windows.contact_email_optional"));
        StyleInput(_reportEmailBox);
        column.Children.Add(_reportEmailBox);

        _reportLogsCheckBox.Content = VText.T("windows.include_logs");
        _reportLogsCheckBox.IsChecked = true;
        StyleCheckBox(_reportLogsCheckBox);
        var logs = new StackPanel { Spacing = 0 };
        logs.Children.Add(_reportLogsCheckBox);
        logs.Children.Add(new TextBlock
        {
            Text = VText.T("windows.report_logs_note"),
            TextWrapping = TextWrapping.Wrap,
            FontSize = 12,
            Foreground = TextMutedBrush,
            Margin = new Thickness(28, 0, 0, 0),
        });
        column.Children.Add(logs);

        column.Children.Add(_reportError);

        _sendReportButton.HorizontalAlignment = HorizontalAlignment.Stretch;
        _sendReportButton.Click += async (_, _) => await SendReportAsync();
        column.Children.Add(_sendReportButton);

        _reportView.Content = CreateColumn(column);
        _reportView.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
        return _reportView;
    }

    private UIElement BuildDetails()
    {
        _detailsView.Content = _detailsContent;
        _detailsView.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
        _detailsContent.MaxWidth = 840;
        _detailsView.SizeChanged += (_, _) => LayoutDetailSections();

        _detailsError.Margin = new Thickness(0, 0, 0, 16);
        _detailsContent.Children.Add(_detailsError);
        _detailsContent.Children.Add(BuildDetailsSummary());

        _sections.Add(CreateSection(VText.T("windows.screenshots"), _screenshotsGroup));
        _sections.Add(CreateSection(VText.T("windows.account"), _accountGroup));
        _sections.Add(CreateSection(VText.T("windows.problems"), _problemsGroup));
        foreach (var section in _sections)
        {
            _sectionsGrid.Children.Add(section);
        }
        _detailsContent.Children.Add(_sectionsGrid);

        var advanced = new StackPanel { Spacing = 8 };
        var toggleContent = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        toggleContent.Children.Add(new TextBlock { Text = VText.T("windows.advanced"), FontSize = 14, Foreground = TextMutedBrush });
        toggleContent.Children.Add(_advancedChevron);
        AutomationProperties.SetName(_advancedToggle, VText.T("windows.advanced"));
        _advancedToggle.Content = toggleContent;
        _advancedToggle.Padding = new Thickness(4, 6, 6, 6);
        StyleQuietButton(_advancedToggle);
        _advancedToggle.Click += (_, _) => SetAdvancedOpen(!_showAdvanced);
        advanced.Children.Add(_advancedToggle);

        _openLogFolderButton.Click += (_, _) =>
        {
            if (ViewModel.MonitorStatus?.LogDirectory is { } logDirectory && !string.IsNullOrWhiteSpace(logDirectory))
            {
                OpenLogFolder(logDirectory);
            }
        };
        _advancedGroup.Footer.Child = _openLogFolderButton;
        advanced.Children.Add(_advancedGroup.Root);
        _detailsContent.Children.Add(advanced);
        SetAdvancedOpen(false);
        return _detailsView;
    }

    private UIElement BuildDetailsSummary()
    {
        var panel = new Grid
        {
            ColumnSpacing = 12,
            RowSpacing = 4,
            Padding = new Thickness(2, 8, 2, 24),
            Margin = new Thickness(0, 0, 0, 28),
            BorderBrush = BorderBrushToken,
            BorderThickness = new Thickness(0, 0, 0, 1),
        };
        panel.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        panel.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        panel.Children.Add(_summaryDot);

        _summaryHeadline.FontSize = 26;
        _summaryHeadline.FontWeight = FontWeights.SemiBold;
        _summaryHeadline.Foreground = TextBrush;
        _summaryHeadline.TextWrapping = TextWrapping.Wrap;
        AutomationProperties.SetHeadingLevel(_summaryHeadline, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level1);
        Grid.SetColumn(_summaryHeadline, 1);
        panel.Children.Add(_summaryHeadline);

        _summarySentence.FontSize = 14;
        _summarySentence.Foreground = TextMutedBrush;
        _summarySentence.TextWrapping = TextWrapping.Wrap;
        Grid.SetRow(_summarySentence, 1);
        Grid.SetColumn(_summarySentence, 1);
        panel.Children.Add(_summarySentence);
        return panel;
    }

    /// <summary>An error about what was typed goes away once the user edits it.</summary>
    private void ClearStaleError()
    {
        if (!ViewModel.IsBusy && ViewModel.ErrorText is not null)
        {
            ViewModel.ClearError();
        }
    }

    // ---- Navigation --------------------------------------------------------

    private void Navigate(Screen screen)
    {
        // An error goes away when the user leaves its screen, but not one
        // whose action is still running somewhere else.
        if (screen != _screen && _errorScreen == _screen && !ViewModel.IsBusy)
        {
            ViewModel.ClearError();
        }

        _screen = screen;
        _homeView.Visibility = VisibleIf(screen == Screen.Home);
        _detailsView.Visibility = VisibleIf(screen == Screen.Details);
        _monitorsView.Visibility = VisibleIf(screen == Screen.Monitors);
        _reportView.Visibility = VisibleIf(screen == Screen.Report);
        _licensesView.Visibility = VisibleIf(screen == Screen.Licenses);

        _brandLink.Visibility = VisibleIf(screen == Screen.Home);
        _backTitle.Visibility = VisibleIf(screen != Screen.Home);
        _screenTitle.Text = screen switch
        {
            Screen.Details => VText.T("windows.status_details"),
            Screen.Monitors => VText.T("windows.what_virtue_monitors"),
            Screen.Report => VText.T("windows.report_an_issue"),
            Screen.Licenses => VText.T("windows.licenses"),
            _ => string.Empty,
        };

        switch (screen)
        {
            case Screen.Details:
                SetAdvancedOpen(false);
                UpdateDetails();
                _detailsView.ChangeView(null, 0, null, true);
                _ = ViewModel.RefreshAsync();
                break;
            case Screen.Licenses:
                if (!_licensesLoaded)
                {
                    _licensesList.ItemsSource = ThirdPartyNotices.Blocks(ThirdPartyNotices.Load(AppContext.BaseDirectory));
                    _licensesLoaded = true;
                }
                break;
            case Screen.Report:
                // Keep an unsent draft (CLIENT-027); start fresh after a send.
                if (!_reportDraftOpen)
                {
                    _reportMessageBox.Text = string.Empty;
                    _reportEmailBox.Text = ViewModel.LoggedIn ? ViewModel.AccountEmail : string.Empty;
                    _reportLogsCheckBox.IsChecked = true;
                    _reportDraftOpen = true;
                }
                _reportValidationError = null;
                break;
        }

        SyncFromViewModel();
        // After layout, since the screen was collapsed until now. Before the
        // window has loaded, the Loaded handler focuses it instead.
        if (Content is FrameworkElement { IsLoaded: true })
        {
            DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => FocusScreen(FocusState.Programmatic));
        }
    }

    /// <summary>
    /// Focuses the current screen's first control, so focus doesn't drop to
    /// the start of the window when the focused screen is collapsed.
    /// </summary>
    private void FocusScreen(FocusState state)
    {
        switch (_screen)
        {
            case Screen.Home when _signInPanel.Visibility == Visibility.Visible:
                _emailTextBox.Focus(FocusState.Programmatic);
                break;
            case Screen.Home:
                _menuButton.Focus(state);
                break;
            case Screen.Report:
                _reportMessageBox.Focus(FocusState.Programmatic);
                break;
            default:
                _backButton.Focus(state);
                break;
        }
    }

    // ---- State -------------------------------------------------------------

    private void ViewModelOnPropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        switch (e.PropertyName)
        {
            case nameof(SessionViewModel.IsBusy) when ViewModel.IsBusy:
                _actionScreen = _screen;
                break;
            case nameof(SessionViewModel.ErrorText) when ViewModel.ErrorText is not null:
                // RunBusyAsync sets the error before it clears IsBusy.
                _errorScreen = ViewModel.IsBusy ? _actionScreen : _screen;
                break;
            case nameof(SessionViewModel.LoggedIn) or nameof(SessionViewModel.AccountEmail):
                // A draft belongs to the account it was started under (CLIENT-027).
                if (_screen == Screen.Report)
                {
                    _reportEmailBox.Text = ViewModel.LoggedIn ? ViewModel.AccountEmail : string.Empty;
                }
                else
                {
                    _reportDraftOpen = false;
                }
                break;
        }

        QueueSync();
    }

    /// <summary>A refresh changes many properties; sync once after them.</summary>
    private void QueueSync()
    {
        if (_syncQueued)
        {
            return;
        }

        _syncQueued = true;
        DispatcherQueue.TryEnqueue(() =>
        {
            _syncQueued = false;
            SyncFromViewModel();
        });
    }

    /// <summary>
    /// Shows the check line as a toast while a manual check is watched: up to
    /// 30 s while checking, since a Store call can hang, then 3 s after the
    /// outcome (CLIENT-027).
    /// </summary>
    private void ShowUpdateNotice()
    {
        if (!_watchingUpdateCheck || ViewModel.UpdateCheckStatusText is not { } text)
        {
            return;
        }

        var checking = ViewModel.IsCheckingForUpdates;
        _updateNoticeTimer ??= CreateUpdateNoticeTimer();
        if (checking && _updateNotice == text)
        {
            // Already counting down the 30 s; don't restart it.
            return;
        }

        _updateNotice = text;
        _updateNoticeTimer.Stop();
        _updateNoticeTimer.Interval = TimeSpan.FromSeconds(checking ? 30 : 3);
        _updateNoticeTimer.Start();
        if (!checking)
        {
            _watchingUpdateCheck = false;
        }

        SyncFromViewModel();
    }

    private Microsoft.UI.Dispatching.DispatcherQueueTimer CreateUpdateNoticeTimer()
    {
        var timer = DispatcherQueue.CreateTimer();
        timer.IsRepeating = false;
        timer.Tick += (_, _) =>
        {
            // A check still running after 30 s finishes in the menu line only.
            _watchingUpdateCheck = false;
            _updateNotice = null;
            SyncFromViewModel();
        };
        return timer;
    }

    private void SyncFromViewModel()
    {
        _updateInfoBar.IsOpen = ViewModel.UpdateReady;
        // A closed InfoBar still takes its margin.
        _updateInfoBar.Visibility = VisibleIf(ViewModel.UpdateReady);
        _updateInfoBar.Message = ViewModel.UpdateInstalling
            ? VText.T("windows.installing_update")
            : ViewModel.UpdateCountdownText is { } countdown
                ? VText.T("windows.restart_in", ("countdown", countdown))
                : VText.T("windows.update_ready_soon");
        _restartNowButton.IsEnabled = !ViewModel.UpdateInstalling;

        var signedOut = ViewModel.HasLoadedStatus && !ViewModel.LoggedIn;
        _signInPanel.Visibility = VisibleIf(signedOut);
        _statusPanel.Visibility = VisibleIf(!signedOut);

        var kind = HomeKind();
        UpdateRing(kind, ViewModel.Phase is MonitorPhase.Paused);
        _headline.Text = ViewModel.Headline;
        _sentence.Text = ViewModel.StatusSentence;

        var partnerCount = ViewModel.MonitorStatus?.PartnerCount;
        _partnersButton.Content = partnerCount switch
        {
            null => VText.T("windows.manage_partners"),
            0 => VText.T("windows.add_partners"),
            _ => VText.T("windows.add_more_partners"),
        };
        var paused = ViewModel.Phase is MonitorPhase.Paused;
        var needsAttention = ViewModel.Phase is MonitorPhase.NeedsAttention or MonitorPhase.Stopped or MonitorPhase.Paused;
        var signedIn = ViewModel.HasLoadedStatus && ViewModel.LoggedIn;
        _resumeButton.Visibility = VisibleIf(signedIn && paused);
        _partnersButton.Visibility = VisibleIf(signedIn && !needsAttention);
        _reportFromHomeButton.Visibility = VisibleIf(signedIn && needsAttention);
        _stopButton.Visibility = VisibleIf(signedIn && !paused);

        // CLIENT-033. Rebuilt only when it changes, since button colors are
        // fixed once its template is applied.
        var announcement = signedIn ? ViewModel.MonitorStatus?.Announcement : null;
        if (announcement != _shownAnnouncement)
        {
            _shownAnnouncement = announcement;
            _announcementHost.Child = announcement is null ? null : CreateAnnouncement(announcement);
        }
        _announcementHost.Visibility = VisibleIf(announcement is not null);

        var busy = ViewModel.IsBusy;
        // While an action runs others are ignored (CLIENT-027).
        _stopButton.IsEnabled = !busy;
        _resumeButton.IsEnabled = !busy;
        _emailTextBox.IsEnabled = !busy;
        _passwordBox.IsEnabled = !busy;
        _deviceNameTextBox.IsEnabled = !busy;
        _signInButton.IsEnabled = !busy;
        _signInButton.Content = busy && ViewModel.TransitionMessage == VText.T("windows.signing_in") ? VText.T("windows.signing_in") : VText.T("windows.sign_in_button");
        _sendReportButton.IsEnabled = !busy;
        _sendReportButton.Content = busy && ViewModel.TransitionMessage == VText.T("windows.sending_report") ? VText.T("windows.sending") : VText.T("windows.send_report");

        var error = _errorScreen == _screen ? ViewModel.ErrorText : null;
        SetSignInError(_screen == Screen.Home && signedOut ? error : null);
        SetError(_homeError, _screen == Screen.Home && !signedOut ? error : null);
        SetError(_detailsError, _screen == Screen.Details ? error : null);
        SetError(_reportError, _screen == Screen.Report ? _reportValidationError ?? error : null);

        // The sign-in and report buttons already say what they are doing.
        var transition = ViewModel.TransitionMessage;
        var toast = transition is not null && transition != VText.T("windows.signing_in") && transition != VText.T("windows.sending_report")
            ? transition
            : _updateNotice;
        _toastText.Text = toast ?? string.Empty;
        _toast.Visibility = VisibleIf(toast is not null);

        _emailInput.Sync();

        var advanced = ViewModel.AdvancedExpanded;
        _serverAddressTextBox.Visibility = VisibleIf(advanced);
        // CLIENT-039: right when collapsed, down when expanded, as in Status Details.
        _signInAdvancedChevron.Glyph = Accordion.Glyph(advanced);
        _signInAdvancedToggle.Expanded = advanced;

        if (_signUpLink is not null)
        {
            _signUpLink.Visibility = VisibleIf(!ViewModel.HasCustomServer);
        }

        _serverAddressInput.Sync();
        _passwordInput.Sync();
        _deviceNameInput.Sync();

        if (_screen == Screen.Details)
        {
            QueueDetailsRender();
        }
    }

    private StatusKind HomeKind() =>
        ViewModel.Phase switch
        {
            MonitorPhase.Loading or MonitorPhase.SignedOut => StatusKind.Neutral,
            MonitorPhase.NeedsAttention or MonitorPhase.Stopped => StatusKind.Bad,
            MonitorPhase.Active => StatusKind.Good,
            _ => StatusKind.Warn,
        };

    private void UpdateRing(StatusKind kind, bool paused)
    {
        var key = paused ? "Paused" : kind.ToString();
        if (_ringKey == key)
        {
            return;
        }

        _ringKey = key;
        var brush = KindBrush(kind);
        _ring.BorderBrush = brush;
        _ring.Child = paused ? CreateGlyph("M9,7 L9,17 M15,7 L15,17", brush, 52, 2.4) : kind switch
        {
            StatusKind.Good => CreateGlyph("M5,12.5 L9.5,17 L19,7.5", brush, 56, 2.4),
            StatusKind.Bad => CreateExclamation(brush),
            _ => CreateThreeDots(brush),
        };
    }

    // ---- Status Details ----------------------------------------------------

    private static int ColumnsFor(double width) => width >= 680 ? 2 : 1;

    /// <summary>Several properties change per refresh; render once after them.</summary>
    private void QueueDetailsRender()
    {
        if (_detailsRenderQueued)
        {
            return;
        }

        _detailsRenderQueued = true;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
        {
            _detailsRenderQueued = false;
            if (_screen == Screen.Details)
            {
                UpdateDetails();
            }
        });
    }

    private void UpdateDetails()
    {
        SetDotKind(_summaryDot, HomeKind());
        SetText(_summaryHeadline, ViewModel.Headline);
        SetText(_summarySentence, DetailsSentence());

        SyncGroup(_screenshotsGroup, ScreenshotRows());
        SyncGroup(_accountGroup, AccountRows());
        SyncGroup(_problemsGroup, new[] { ProblemRow() });
        SyncGroup(_advancedGroup, AdvancedRows().Select(r => new RowSpec(null, r.Label, r.Value)).ToList());
        _advancedGroup.Footer.Visibility = VisibleIf(!string.IsNullOrWhiteSpace(ViewModel.MonitorStatus?.LogDirectory));
        LayoutDetailSections();
    }

    /// <summary>Moves the sections between one and two columns; nothing is rebuilt.</summary>
    private void LayoutDetailSections()
    {
        var columns = ColumnsFor(_detailsView.ActualWidth);
        if (columns == _detailsColumns)
        {
            return;
        }

        _detailsColumns = columns;
        _sectionsGrid.ColumnDefinitions.Clear();
        _sectionsGrid.RowDefinitions.Clear();
        for (var c = 0; c < columns; c++)
        {
            _sectionsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        }

        for (var i = 0; i < _sections.Count; i++)
        {
            if (i % columns == 0)
            {
                _sectionsGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            }

            Grid.SetRow(_sections[i], i / columns);
            Grid.SetColumn(_sections[i], i % columns);
        }
    }

    private void SetAdvancedOpen(bool open)
    {
        _showAdvanced = open;
        _advancedChevron.Glyph = Accordion.Glyph(open);
        _advancedToggle.Expanded = open;
        _advancedGroup.Root.Visibility = VisibleIf(open);
    }

    private string DetailsSentence() =>
        ViewModel.Phase switch
        {
            MonitorPhase.Waiting => VText.T("windows.details_waiting"),
            MonitorPhase.Active => VText.T("windows.details_active"),
            _ => ViewModel.StatusSentence,
        };

    private List<RowSpec> ScreenshotRows()
    {
        var status = ViewModel.MonitorStatus;
        var signedIn = ViewModel.LoggedIn;
        var rows = new List<RowSpec>();
        if (ViewModel.LastScreenshotAtMs is long last)
        {
            rows.Add(new RowSpec(StatusKind.Good, VText.T("windows.last_screenshot"), StatusTimestamp.Short(last)));
        }
        else if (signedIn)
        {
            rows.Add(new RowSpec(StatusKind.Warn, VText.T("windows.last_screenshot"), VText.T("windows.none_yet"), VText.T("windows.first_screenshot_hint")));
        }
        else
        {
            rows.Add(new RowSpec(StatusKind.Neutral, VText.T("windows.last_screenshot"), VText.T("windows.none")));
        }

        if (status is null)
        {
            rows.Add(new RowSpec(StatusKind.Neutral, VText.T("windows.waiting_to_upload"), VText.T("windows.unknown")));
        }
        else
        {
            var waiting = status.PendingBatchCount;
            rows.Add(new RowSpec(signedIn ? StatusKind.Good : StatusKind.Neutral, VText.T("windows.waiting_to_upload"), waiting.ToString()));
        }

        return rows;
    }

    private List<RowSpec> AccountRows()
    {
        var rows = new List<RowSpec>();
        if (ViewModel.LoggedIn)
        {
            rows.Add(new RowSpec(StatusKind.Good, VText.T("windows.signed_in"), string.IsNullOrWhiteSpace(ViewModel.AccountEmail) ? VText.T("windows.yes") : ViewModel.AccountEmail));
            var count = ViewModel.MonitorStatus?.PartnerCount;
            rows.Add(count switch
            {
                null => new RowSpec(StatusKind.Neutral, VText.T("windows.partners"), VText.T("windows.unknown")),
                0 => new RowSpec(StatusKind.Warn, VText.T("windows.partners"), "0", VText.T("windows.add_partner_hint")),
                _ => new RowSpec(StatusKind.Good, VText.T("windows.partners"), count.Value.ToString()),
            });
        }
        else
        {
            rows.Add(new RowSpec(StatusKind.Neutral, VText.T("windows.signed_in"), ViewModel.HasLoadedStatus ? VText.T("windows.no") : VText.T("windows.loading")));
        }

        return rows;
    }

    private RowSpec ProblemRow()
    {
        var status = ViewModel.MonitorStatus;
        if (ViewModel.Phase == MonitorPhase.Stopped && !string.IsNullOrWhiteSpace(ViewModel.MonitorError))
        {
            return new RowSpec(StatusKind.Bad, VText.T("windows.last_problem"), VText.T("windows.could_not_start"), ViewModel.StatusSentence);
        }

        if (status?.RecentErrors is { Count: > 0 } errors)
        {
            // A past error needs no action, so it reads as a warning for a
            // day and as neutral after that.
            var newest = errors.OrderByDescending(e => e.AtMs).First();
            var recent = DateTimeOffset.UtcNow - DateTimeOffset.FromUnixTimeMilliseconds(newest.AtMs) < TimeSpan.FromDays(1);
            return new RowSpec(recent ? StatusKind.Warn : StatusKind.Neutral, VText.T("windows.last_problem"), StatusTimestamp.Short(newest.AtMs), newest.Message);
        }

        return status is null
            ? new RowSpec(StatusKind.Neutral, VText.T("windows.recent_problems"), VText.T("windows.unknown"))
            : new RowSpec(StatusKind.Good, VText.T("windows.recent_problems"), VText.T("windows.none"));
    }

    private List<(string Label, string Value)> AdvancedRows()
    {
        var status = ViewModel.MonitorStatus;
        var rows = new List<(string Label, string Value)>
        {
            (VText.T("windows.device_name"), DisplayOrPlaceholder(status?.DeviceName)),
            (VText.T("windows.device_id"), DisplayOrPlaceholder(ViewModel.DeviceId)),
            (VText.T("windows.api_url"), string.IsNullOrWhiteSpace(status?.ApiBaseUrl) ? VText.T("windows.value_unknown") : status!.ApiBaseUrl!),
            (VText.T("windows.capture_interval"), status?.CaptureIntervalSeconds is long capture ? $"{capture}s" : VText.T("windows.value_unknown")),
            (VText.T("windows.batch_window"), status?.BatchWindowSeconds is long batch ? $"{batch}s" : VText.T("windows.value_unknown")),
            (VText.T("windows.last_upload"), FormatTimestamp(status?.LastBatchAtMs)),
            (VText.T("windows.waiting_in_batch"), (status?.PendingBatchCount ?? 0).ToString()),
            (VText.T("windows.pending_requests"), ViewModel.PendingRequestCount.ToString()),
            (VText.T("windows.monitor_state"), ViewModel.MonitorStateDisplay),
            (VText.T("windows.last_loop"), FormatTimestamp(status?.LastLoopAtMs)),
            (VText.T("windows.last_attempt"), FormatTimestamp(status?.LastScreenshotAttemptAtMs)),
            (VText.T("windows.last_screenshot"), FormatTimestamp(ViewModel.LastScreenshotAtMs)),
            (VText.T("windows.last_skip_reason"), string.IsNullOrEmpty(status?.LastSkipReason) ? VText.T("windows.value_none") : status.LastSkipReason),
        };

        var errors = status?.RecentErrors;
        if (errors is null || errors.Count == 0)
        {
            rows.Add((VText.T("windows.recent_errors"), VText.T("windows.value_none")));
        }
        else
        {
            foreach (var error in errors.OrderByDescending(e => e.AtMs))
            {
                rows.Add(($"{FormatTimestamp(error.AtMs)} · {error.Context}", error.Message));
            }
        }

        rows.Add((VText.T("windows.build_row"), string.IsNullOrWhiteSpace(ViewModel.WindowsPackageVersion)
            ? ViewModel.BuildLabel
            : VText.T("windows.build_with_package", ("build_label", ViewModel.BuildLabel), ("package", ViewModel.WindowsPackageVersion))));
        rows.Add((VText.T("windows.logs"), DisplayOrPlaceholder(status?.LogDirectory)));
        return rows;
    }

    // ---- Actions -----------------------------------------------------------

    private async Task ForceCaptureAsync()
    {
        var result = await ViewModel.ForceCaptureAsync();
        if (result is not null)
        {
            // The interop call waited for the batch, so `result.Message` says
            // what really happened: uploaded, gated, or still in flight.
            await ShowMessageAsync(result.Outcome == "uploaded" ? VText.T("windows.screenshot_uploaded") : VText.T("windows.test_screenshot"), result.Message);
        }
    }

    private async Task SendReportAsync()
    {
        var message = _reportMessageBox.Text.Trim();
        if (string.IsNullOrEmpty(message))
        {
            _reportValidationError = VText.T("windows.describe_issue_error");
            SyncFromViewModel();
            _reportMessageBox.Focus(FocusState.Programmatic);
            return;
        }

        _reportValidationError = null;
        var contactEmail = _reportEmailBox.Text.Trim();
        if (ViewModel.NeedsEmailWarning(contactEmail) && !await ConfirmSendWithoutEmailAsync())
        {
            _reportEmailBox.Focus(FocusState.Programmatic);
            return;
        }

        var succeeded = await ViewModel.SubmitBugReportAsync(
            message,
            string.IsNullOrEmpty(contactEmail) ? null : contactEmail,
            _reportLogsCheckBox.IsChecked == true);

        if (!succeeded)
        {
            // The error shows on this screen through SyncFromViewModel.
            return;
        }

        _reportDraftOpen = false;
        await ShowMessageAsync(VText.T("windows.report_sent"), VText.T("windows.report_sent_thanks"));
        // Only leave the form; the user may have moved on while it sent.
        if (_screen == Screen.Report)
        {
            Navigate(Screen.Home);
        }
    }

    /// <summary>True for "Send anyway"; "Add email" and Escape send nothing (CLIENT-016).</summary>
    private async Task<bool> ConfirmSendWithoutEmailAsync()
    {
        var dialog = new ContentDialog
        {
            Content = new TextBlock { Text = VText.T("windows.cannot_reply"), TextWrapping = TextWrapping.Wrap, Foreground = TextBrush, MaxWidth = 380 },
            PrimaryButtonText = VText.T("windows.add_email"),
            SecondaryButtonText = VText.T("windows.send_anyway"),
            DefaultButton = ContentDialogButton.Primary,
        };
        ApplyDialogTheme(dialog, (AccentBrush, AccentHoverBrush, AccentPressedBrush));
        return await ShowDialogAsync(dialog) == ContentDialogResult.Secondary;
    }

    public async Task<bool> ShowStopMonitoringConfirmationAsync()
    {
        return await ConfirmAsync(
            VText.T("windows.exit_confirm_title"),
            VText.T("windows.exit_confirm_message"),
            VText.T("windows.may_be_alerted"),
            VText.T("windows.stop_monitoring"));
    }

    /// <summary>
    /// After a stop that failed because monitoring was not running (CLIENT-011):
    /// nothing is being monitored, so the user may exit anyway.
    /// </summary>
    public async Task<bool> ShowExitAnywayConfirmationAsync(string? error)
    {
        return await ConfirmAsync(
            VText.T("windows.could_not_stop"),
            VText.T("windows.not_running", ("error", error)).TrimEnd(),
            VText.T("windows.exit_records_no_stop"),
            VText.T("windows.exit_anyway"));
    }

    private async Task<bool> ShowLogoutConfirmationAsync()
    {
        return await ConfirmAsync(
            VText.T("windows.sign_out_confirm_title"),
            VText.T("windows.sign_out_confirm_message"),
            VText.T("windows.may_be_alerted_again"),
            VText.T("windows.sign_out"));
    }

    /// <summary>
    /// A destructive confirmation: the action button is red and nothing is the
    /// default, so Enter can't confirm by accident and Esc cancels.
    /// </summary>
    private async Task<bool> ConfirmAsync(string title, string body, string warning, string action)
    {
        var content = new StackPanel { Spacing = 8, MaxWidth = 420 };
        content.Children.Add(new TextBlock { Text = body, TextWrapping = TextWrapping.Wrap, Foreground = TextBrush });
        content.Children.Add(new TextBlock { Text = warning, TextWrapping = TextWrapping.Wrap, Foreground = TextBrush, FontWeight = FontWeights.SemiBold });

        var dialog = new ContentDialog
        {
            Title = title,
            Content = content,
            PrimaryButtonText = action,
            CloseButtonText = VText.T("windows.cancel"),
            DefaultButton = ContentDialogButton.None,
        };
        // With no default button the dialog focuses its first button, the red
        // action, so Enter would confirm. Start on Cancel instead (CLIENT-027).
        dialog.Opened += (_, _) => FindDescendant<Button>(dialog, "CloseButton")?.Focus(FocusState.Programmatic);
        ApplyDialogTheme(dialog, (BadBrush, BadHoverBrush, BadHoverBrush));
        dialog.PrimaryButtonStyle = (Style)Application.Current.Resources["AccentButtonStyle"];
        var result = await ShowDialogAsync(dialog);
        return result == ContentDialogResult.Primary;
    }

    private async Task ShowMessageAsync(string title, string message)
    {
        var dialog = new ContentDialog
        {
            Title = title,
            Content = new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, Foreground = TextBrush, MaxWidth = 380 },
            CloseButtonText = VText.T("windows.close"),
            DefaultButton = ContentDialogButton.Close,
        };
        ApplyDialogTheme(dialog, (AccentBrush, AccentHoverBrush, AccentPressedBrush));
        await ShowDialogAsync(dialog);
    }

    /// <summary>Shows the dialog once any dialog already open has closed.</summary>
    private async Task<ContentDialogResult> ShowDialogAsync(ContentDialog dialog)
    {
        await _dialogGate.WaitAsync();
        try
        {
            if (Content is FrameworkElement root)
            {
                dialog.XamlRoot = root.XamlRoot;
                dialog.RequestedTheme = ElementTheme.Light;
            }

            return await dialog.ShowAsync();
        }
        finally
        {
            _dialogGate.Release();
        }
    }

    private static T? FindDescendant<T>(DependencyObject parent, string name)
        where T : FrameworkElement
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); i++)
        {
            var child = VisualTreeHelper.GetChild(parent, i);
            if (child is T match && match.Name == name)
            {
                return match;
            }

            if (FindDescendant<T>(child, name) is { } found)
            {
                return found;
            }
        }

        return null;
    }

    private static void ApplyDialogTheme(ContentDialog dialog, (SolidColorBrush Normal, SolidColorBrush Hover, SolidColorBrush Pressed) accent)
    {
        var r = dialog.Resources;
        r["ContentDialogBackground"] = BgBrush;
        r["ContentDialogTopOverlay"] = BgBrush;
        r["ContentDialogForeground"] = TextBrush;
        r["ContentDialogBorderBrush"] = BorderBrushToken;
        r["ContentDialogSeparatorBorderBrush"] = BorderBrushToken;

        r["AccentButtonBackground"] = accent.Normal;
        r["AccentButtonBackgroundPointerOver"] = accent.Hover;
        r["AccentButtonBackgroundPressed"] = accent.Pressed;
        r["AccentButtonForeground"] = OnAccentBrush;
        r["AccentButtonForegroundPointerOver"] = OnAccentBrush;
        r["AccentButtonForegroundPressed"] = OnAccentBrush;
        r["AccentButtonBorderBrush"] = accent.Normal;
        r["AccentButtonBorderBrushPointerOver"] = accent.Hover;
        r["AccentButtonBorderBrushPressed"] = accent.Pressed;

        r["ButtonBackground"] = SurfaceBrush;
        r["ButtonBackgroundPointerOver"] = BgSubtleBrush;
        r["ButtonBackgroundPressed"] = BgSubtleBrush;
        r["ButtonForeground"] = TextBrush;
        r["ButtonForegroundPointerOver"] = TextBrush;
        r["ButtonForegroundPressed"] = TextBrush;
        r["ButtonBorderBrush"] = BorderBrushToken;
        r["ButtonBorderBrushPointerOver"] = BorderHoverBrush;
        r["ButtonBorderBrushPressed"] = BorderHoverBrush;
    }

    // ---- Building blocks ---------------------------------------------------

    private static UIElement CreateColumn(UIElement content) =>
        new Border
        {
            Child = content,
            MaxWidth = 448,
            Padding = new Thickness(24, 20, 24, 28),
            VerticalAlignment = VerticalAlignment.Top,
        };

    private static Border CreateCard(UIElement content) =>
        new()
        {
            Background = SurfaceBrush,
            CornerRadius = new CornerRadius(8),
            BorderBrush = BorderBrushToken,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(16),
            Child = content,
        };

    private static FrameworkElement CreateSection(string title, RowGroup group)
    {
        var section = new StackPanel { Spacing = 10 };
        var heading = new TextBlock
        {
            Text = title,
            FontSize = 15,
            FontWeight = FontWeights.SemiBold,
            Foreground = TextBrush,
            Margin = new Thickness(2, 0, 0, 0),
        };
        AutomationProperties.SetHeadingLevel(heading, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level2);
        section.Children.Add(heading);
        section.Children.Add(group.Root);
        return section;
    }

    /// <summary>What one Status Details row shows.</summary>
    private readonly record struct RowSpec(StatusKind? Kind, string Label, string Value, string? Hint = null);

    /// <summary>
    /// A bordered group of rows, with an optional footer under them. Rows are
    /// reused by position, so a refresh only changes the text that changed.
    /// </summary>
    private sealed class RowGroup
    {
        public RowGroup()
        {
            var stack = new StackPanel();
            stack.Children.Add(Rows);
            stack.Children.Add(Footer);
            Root = new Border
            {
                Background = SurfaceBrush,
                CornerRadius = new CornerRadius(8),
                BorderBrush = BorderBrushToken,
                BorderThickness = new Thickness(1),
                Child = stack,
            };
        }

        public Border Root { get; }

        public StackPanel Rows { get; } = new();

        public Border Footer { get; } = new()
        {
            Padding = new Thickness(14, 12, 14, 12),
            BorderBrush = BorderBrushToken,
            BorderThickness = new Thickness(0, 1, 0, 0),
            Visibility = Visibility.Collapsed,
        };

        public List<DetailRow> Items { get; } = new();
    }

    /// <summary>
    /// Dot, muted label, right-aligned value, and a hint underneath only when
    /// the user must act. Long values wrap in the space the label leaves.
    /// </summary>
    private sealed class DetailRow
    {
        public DetailRow()
        {
            Root.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Root.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Root.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            Root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            Root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            Root.Children.Add(Dot);
            Grid.SetColumn(Label, 1);
            Root.Children.Add(Label);
            Grid.SetColumn(Value, 2);
            Root.Children.Add(Value);
            Grid.SetRow(Hint, 1);
            Grid.SetColumn(Hint, 1);
            Grid.SetColumnSpan(Hint, 2);
            Root.Children.Add(Hint);
        }

        public Grid Root { get; } = new() { Padding = new Thickness(14), RowSpacing = 4, BorderBrush = BorderBrushToken };

        public Ellipse Dot { get; } = new() { Width = 10, Height = 10, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 5, 0, 0) };

        public TextBlock Label { get; } = new() { FontSize = 13, Foreground = TextMutedBrush, MaxWidth = 240, TextWrapping = TextWrapping.Wrap };

        public TextBlock Value { get; } = new()
        {
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            TextAlignment = TextAlignment.Right,
            HorizontalAlignment = HorizontalAlignment.Right,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true,
        };

        public TextBlock Hint { get; } = new() { FontSize = 12, Foreground = TextMutedBrush, TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true };
    }

    private static void SyncGroup(RowGroup group, IReadOnlyList<RowSpec> specs)
    {
        while (group.Items.Count < specs.Count)
        {
            var row = new DetailRow();
            row.Root.BorderThickness = new Thickness(0, group.Items.Count == 0 ? 0 : 1, 0, 0);
            group.Items.Add(row);
            group.Rows.Children.Add(row.Root);
        }

        while (group.Items.Count > specs.Count)
        {
            group.Items.RemoveAt(group.Items.Count - 1);
            group.Rows.Children.RemoveAt(group.Rows.Children.Count - 1);
        }

        for (var i = 0; i < specs.Count; i++)
        {
            UpdateRow(group.Items[i], specs[i]);
        }
    }

    private static void UpdateRow(DetailRow row, RowSpec spec)
    {
        row.Dot.Visibility = VisibleIf(spec.Kind is not null);
        row.Root.ColumnSpacing = spec.Kind is null ? 0 : 12;
        if (spec.Kind is { } kind)
        {
            SetDotKind(row.Dot, kind);
        }

        row.Label.Margin = new Thickness(0, 1, spec.Kind is null ? 12 : 0, 0);
        SetText(row.Label, spec.Label);
        SetText(row.Value, spec.Value);
        row.Value.Foreground = spec.Kind switch
        {
            StatusKind.Bad => BadBrush,
            StatusKind.Warn => LinkBrush,
            _ => TextBrush,
        };
        SetText(row.Hint, spec.Hint ?? string.Empty);
        row.Hint.Visibility = VisibleIf(spec.Hint is not null);
        AutomationProperties.SetName(row.Root, spec.Hint is null ? $"{spec.Label}: {spec.Value}" : $"{spec.Label}: {spec.Value}. {spec.Hint}");
    }

    /// <summary>Re-setting text can clear a selection, so only set a change.</summary>
    private static void SetText(TextBlock block, string text)
    {
        if (block.Text != text)
        {
            block.Text = text;
        }
    }

    private static Ellipse CreateDot(StatusKind kind, double size)
    {
        var dot = new Ellipse { Width = size, Height = size, VerticalAlignment = VerticalAlignment.Center };
        SetDotKind(dot, kind);
        return dot;
    }

    private static void SetDotKind(Ellipse dot, StatusKind kind)
    {
        dot.Fill = KindBrush(kind);
        AutomationProperties.SetName(dot, kind switch
        {
            StatusKind.Good => VText.T("windows.status_working"),
            StatusKind.Warn => VText.T("windows.status_waiting"),
            StatusKind.Bad => VText.T("windows.status_needs_attention"),
            _ => VText.T("windows.status_not_applicable"),
        });
    }

    private static SolidColorBrush KindBrush(StatusKind kind) =>
        kind switch
        {
            StatusKind.Good => GoodBrush,
            StatusKind.Warn => WarnBrush,
            StatusKind.Bad => BadBrush,
            _ => NeutralBrush,
        };

    /// <summary>A stroked glyph drawn on a 24-unit grid, scaled to <paramref name="size"/>.</summary>
    private static Viewbox CreateGlyph(string data, Brush brush, double size, double strokeThickness)
    {
        var canvas = new Grid { Width = 24, Height = 24 };
        canvas.Children.Add(new Path
        {
            Data = (Geometry)XamlBindingHelper.ConvertValue(typeof(Geometry), data),
            Stroke = brush,
            StrokeThickness = strokeThickness,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
            StrokeLineJoin = PenLineJoin.Round,
        });
        return new Viewbox { Width = size, Height = size, Child = canvas };
    }

    private static Viewbox CreateExclamation(Brush brush)
    {
        var box = CreateGlyph("M12,6 L12,14", brush, 52, 2);
        if (box.Child is Grid canvas)
        {
            canvas.Children.Add(new Ellipse { Width = 2.2, Height = 2.2, Fill = brush, Margin = new Thickness(10.9, 16.9, 0, 0), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top });
        }
        return box;
    }

    private static Viewbox CreateThreeDots(Brush brush)
    {
        var canvas = new Grid { Width = 24, Height = 24 };
        foreach (var x in new[] { 6.0, 12.0, 18.0 })
        {
            canvas.Children.Add(new Ellipse
            {
                Width = 3.6,
                Height = 3.6,
                Fill = brush,
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(x - 1.8, 12 - 1.8, 0, 0),
            });
        }
        return new Viewbox { Width = 52, Height = 52, Child = canvas };
    }

    /// <summary>
    /// The V from <c>landing/public/logo.svg</c>, translated so its viewBox is
    /// cropped to <c>3 6 54 58</c>.
    /// </summary>
    private static Viewbox CreateLogo(double height)
    {
        var canvas = new Grid { Width = 54, Height = 58 };
        foreach (var data in new[]
                 {
                     "M0.875342,1.45582 l19.617861,46.49865 6.207601,-14.75956 -12.019272,-31.74121 z",
                     "M43.380729,1.47666 l-21.288034,49.2949 c0,0 6.922226,8.9725 12.372314,-4.64125 6.834393,-17.43578 13.178419,-27.2295 18.632133,-44.65905 z",
                 })
        {
            canvas.Children.Add(new Path
            {
                Data = (Geometry)XamlBindingHelper.ConvertValue(typeof(Geometry), data),
                Fill = LogoBrush,
                Stroke = LogoBrush,
                StrokeThickness = 0.388117,
                StrokeLineJoin = PenLineJoin.Round,
            });
        }

        var box = new Viewbox { Height = height, Child = canvas };
        AutomationProperties.SetAccessibilityView(box, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw);
        return box;
    }

    private static MenuFlyoutItem CreateMenuItem(string text, string glyph)
    {
        var item = new MenuFlyoutItem { Text = text, Icon = new FontIcon { Glyph = glyph } };
        item.Resources["MenuFlyoutItemBackgroundPointerOver"] = BgSubtleBrush;
        item.Resources["MenuFlyoutItemBackgroundPressed"] = BorderBrushToken;
        return item;
    }

    private static MenuFlyoutItem CreateMenuNote(string text)
    {
        var item = new MenuFlyoutItem { Text = text, IsEnabled = false, FontSize = 12 };
        item.Resources["MenuFlyoutItemForegroundDisabled"] = TextMutedBrush;
        return item;
    }

    private static Style CreateMenuPresenterStyle()
    {
        var style = new Style(typeof(MenuFlyoutPresenter));
        style.Setters.Add(new Setter(Control.BackgroundProperty, SurfaceBrush));
        style.Setters.Add(new Setter(Control.BorderBrushProperty, BorderBrushToken));
        style.Setters.Add(new Setter(FrameworkElement.MinWidthProperty, 240d));
        return style;
    }

    private static HyperlinkButton CreateLink(string text, string url)
    {
        var link = new HyperlinkButton
        {
            Content = text,
            NavigateUri = new Uri(url),
            HorizontalAlignment = HorizontalAlignment.Left,
            Padding = new Thickness(0, 4, 0, 4),
            Foreground = LinkBrush,
        };
        link.Resources["HyperlinkButtonForeground"] = LinkBrush;
        link.Resources["HyperlinkButtonForegroundPointerOver"] = LinkBrush;
        link.Resources["HyperlinkButtonForegroundPressed"] = LinkBrush;
        link.Resources["HyperlinkButtonBackgroundPointerOver"] = new SolidColorBrush(Colors.Transparent);
        link.Resources["HyperlinkButtonBackgroundPressed"] = new SolidColorBrush(Colors.Transparent);
        return link;
    }

    // CLIENT-033: info reads as a small link (or muted text without one);
    // warning and urgent sit on an orange or red background. With a url,
    // clicking it opens the url.
    private static UIElement CreateAnnouncement(AnnouncementPayload announcement)
    {
        var prominent = announcement.Level is "warning" or "urgent";
        Uri? url = Uri.TryCreate(announcement.Url, UriKind.Absolute, out var parsed) ? parsed : null;
        var box = new Border
        {
            Background = announcement.Level switch
            {
                "urgent" => AnnouncementUrgentBrush,
                "warning" => AnnouncementWarningBrush,
                _ => null,
            },
            CornerRadius = new CornerRadius(6),
            Padding = prominent ? new Thickness(14, 10, 14, 10) : new Thickness(0, 4, 0, 4),
            Child = new TextBlock
            {
                Text = announcement.Message,
                TextWrapping = TextWrapping.Wrap,
                TextAlignment = prominent ? TextAlignment.Left : TextAlignment.Center,
                FontSize = prominent ? 14 : 12,
                FontWeight = prominent ? FontWeights.Medium : FontWeights.Normal,
                Foreground = prominent ? OnAccentBrush : url is null ? TextMutedBrush : LinkBrush,
                TextDecorations = url is null
                    ? Windows.UI.Text.TextDecorations.None
                    : Windows.UI.Text.TextDecorations.Underline,
            },
        };
        if (url is null)
        {
            return box;
        }

        var button = new Button
        {
            Content = box,
            Padding = new Thickness(0),
            CornerRadius = new CornerRadius(6),
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
        };
        StyleQuietButton(button);
        AutomationProperties.SetName(button, announcement.Message);
        ToolTipService.SetToolTip(button, url.AbsoluteUri);
        button.Click += (_, _) => OpenInBrowser(url.AbsoluteUri);
        return button;
    }

    private static InfoBar CreateErrorBar() =>
        new()
        {
            Severity = InfoBarSeverity.Error,
            IsClosable = false,
            IsOpen = false,
            Visibility = Visibility.Collapsed,
        };

    private static TextBlock CreateSignInError()
    {
        var text = new TextBlock
        {
            Foreground = BadBrush,
            FontSize = 13,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed,
        };
        AutomationProperties.SetLiveSetting(text, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Assertive);
        return text;
    }

    private void SetSignInError(string? message)
    {
        var open = !string.IsNullOrWhiteSpace(message);
        _signInError.Text = message ?? string.Empty;
        _signInError.Visibility = VisibleIf(open);
    }

    private static void SetError(InfoBar bar, string? message)
    {
        var open = !string.IsNullOrWhiteSpace(message);
        bar.Message = message ?? string.Empty;
        bar.IsOpen = open;
        // A closed InfoBar still takes its margin and panel spacing.
        bar.Visibility = VisibleIf(open);
    }

    // Filled accent action (the primary button on each screen).
    private static Button CreatePrimaryButton(string text)
    {
        var button = new Button
        {
            Content = text,
            Padding = new Thickness(20, 8, 20, 9),
            FontSize = 14,
        };
        var r = button.Resources;
        r["ButtonBackground"] = AccentBrush;
        r["ButtonBackgroundPointerOver"] = AccentHoverBrush;
        r["ButtonBackgroundPressed"] = AccentPressedBrush;
        r["ButtonBackgroundDisabled"] = BorderHoverBrush;
        r["ButtonForeground"] = OnAccentBrush;
        r["ButtonForegroundPointerOver"] = OnAccentBrush;
        r["ButtonForegroundPressed"] = OnAccentBrush;
        r["ButtonForegroundDisabled"] = OnAccentBrush;
        r["ButtonBorderBrush"] = AccentBrush;
        r["ButtonBorderBrushPointerOver"] = AccentHoverBrush;
        r["ButtonBorderBrushPressed"] = AccentPressedBrush;
        r["ButtonBorderBrushDisabled"] = BorderHoverBrush;
        return button;
    }

    // Surface-filled secondary action on a hairline border.
    private static Button CreateSecondaryButton(string text)
    {
        var button = new Button
        {
            Content = text,
            Padding = new Thickness(20, 8, 20, 9),
            FontSize = 14,
        };
        var r = button.Resources;
        r["ButtonBackground"] = SurfaceBrush;
        r["ButtonBackgroundPointerOver"] = BgSubtleBrush;
        r["ButtonBackgroundPressed"] = BgSubtleBrush;
        r["ButtonForeground"] = TextBrush;
        r["ButtonForegroundPointerOver"] = TextBrush;
        r["ButtonForegroundPressed"] = TextBrush;
        r["ButtonBorderBrush"] = BorderBrushToken;
        r["ButtonBorderBrushPointerOver"] = BorderHoverBrush;
        r["ButtonBorderBrushPressed"] = BorderHoverBrush;
        return button;
    }

    private static Button CreateIconButton(string glyph, string name, double width, double height)
    {
        var button = new Button { Content = new FontIcon { Glyph = glyph, FontSize = 14, Foreground = TextBrush } };
        StyleIconButton(button, width, height);
        AutomationProperties.SetName(button, name);
        ToolTipService.SetToolTip(button, name);
        return button;
    }

    // Borderless until hovered: the menu, back and reveal buttons.
    private static void StyleIconButton(Button button, double width, double height)
    {
        button.Width = width;
        button.Height = height;
        button.Padding = new Thickness(0);
        StyleQuietButton(button);
    }

    private static void StyleQuietButton(Button button)
    {
        var transparent = new SolidColorBrush(Colors.Transparent);
        button.Background = transparent;
        button.BorderThickness = new Thickness(0);
        var r = button.Resources;
        r["ButtonBackground"] = transparent;
        r["ButtonBackgroundPointerOver"] = BgSubtleBrush;
        r["ButtonBackgroundPressed"] = BorderBrushToken;
        r["ButtonBorderBrush"] = transparent;
        r["ButtonBorderBrushPointerOver"] = transparent;
        r["ButtonBorderBrushPressed"] = transparent;
    }

    // Surface-filled input on a hairline border; the focus line goes accent.
    private static void StyleInput(Control input)
    {
        input.FontSize = 14;
        input.MinHeight = 36;
        var r = input.Resources;
        r["TextControlBackground"] = SurfaceBrush;
        r["TextControlBackgroundPointerOver"] = SurfaceBrush;
        r["TextControlBackgroundFocused"] = SurfaceBrush;
        r["TextControlBorderBrush"] = BorderHoverBrush;
        r["TextControlBorderBrushPointerOver"] = TextMutedBrush;
        r["TextControlBorderBrushFocused"] = AccentBrush;
        r["TextControlForeground"] = TextBrush;
        r["TextControlForegroundPointerOver"] = TextBrush;
        r["TextControlForegroundFocused"] = TextBrush;
        r["TextControlPlaceholderForeground"] = TextMutedBrush;
        r["TextControlPlaceholderForegroundPointerOver"] = TextMutedBrush;
        r["TextControlPlaceholderForegroundFocused"] = TextMutedBrush;
    }

    // The CheckBox template's visual states set the label color from theme
    // resources, overriding Foreground, so pin every state to the text color
    // with an accent-filled box when checked.
    private static void StyleCheckBox(CheckBox checkBox)
    {
        var r = checkBox.Resources;
        foreach (var state in new[] { "Unchecked", "Checked", "Indeterminate" })
        {
            foreach (var suffix in new[] { "", "PointerOver", "Pressed" })
            {
                r[$"CheckBoxForeground{state}{suffix}"] = TextBrush;
            }
        }

        foreach (var suffix in new[] { "", "PointerOver", "Pressed" })
        {
            r[$"CheckBoxCheckBackgroundFillChecked{suffix}"] = AccentBrush;
            r[$"CheckBoxCheckBackgroundStrokeChecked{suffix}"] = AccentBrush;
            r[$"CheckBoxCheckGlyphForegroundChecked{suffix}"] = OnAccentBrush;
            r[$"CheckBoxCheckBackgroundStrokeUnchecked{suffix}"] = TextMutedBrush;
        }
    }

    private static Visibility VisibleIf(bool visible) => visible ? Visibility.Visible : Visibility.Collapsed;

    // ---- Window plumbing ---------------------------------------------------

    private void SetWindowIcon()
    {
        var iconCandidates = new[]
        {
            System.IO.Path.Combine(AppContext.BaseDirectory, "Assets", "app-icon.ico"),
            System.IO.Path.Combine(AppContext.BaseDirectory, "app-icon.ico"),
        };

        foreach (var path in iconCandidates)
        {
            if (File.Exists(path))
            {
                _appWindow.SetIcon(path);
                return;
            }
        }
    }

    /// <summary>
    /// Sizes the window from effective pixels so it opens at the same visual
    /// size at any display scaling, and centers it in the work area of the
    /// monitor it opens on (see <see cref="InitialWindowBounds"/>).
    /// </summary>
    private void SetInitialBounds()
    {
        var dpi = GetDpiForWindow(WindowNative.GetWindowHandle(this));
        var workArea = DisplayArea.GetFromWindowId(_appWindow.Id, DisplayAreaFallback.Primary).WorkArea;
        var bounds = InitialWindowBounds.Compute(
            dpi,
            new PixelRect(workArea.X, workArea.Y, workArea.Width, workArea.Height));
        _appWindow.MoveAndResize(new RectInt32(bounds.X, bounds.Y, bounds.Width, bounds.Height));
    }

    private AppWindow ResolveAppWindow()
    {
        var windowHandle = WindowNative.GetWindowHandle(this);
        var windowId = Microsoft.UI.Win32Interop.GetWindowIdFromWindow(windowHandle);
        return AppWindow.GetFromWindowId(windowId);
    }

    private void AppWindowOnClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        if (_allowClose)
        {
            return;
        }

        args.Cancel = true;
        HideToTray();
    }

    private static void OpenLogFolder(string logDirectory)
    {
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = logDirectory,
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            // Nothing actionable for the user here — the path is listed under
            // Advanced either way, so a failed launch isn't worth an error dialog.
            System.Diagnostics.Debug.WriteLine($"failed to open log folder: {ex}");
        }
    }

    private static void OpenInBrowser(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = url,
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine($"failed to open {url}: {ex}");
        }
    }

    private static string DisplayOrPlaceholder(string? value) =>
        string.IsNullOrWhiteSpace(value) ? VText.T("windows.value_none") : value;

    /// <summary>Local time with a relative age (CLIENT-007).</summary>
    private static string FormatTimestamp(long? value) => StatusTimestamp.Full(value);

    private static SolidColorBrush HexBrush(string value) => new(ColorFromHex(value));

    private static Windows.UI.Color ColorFromHex(string value)
    {
        var hex = value.TrimStart('#');
        if (hex.Length != 6)
        {
            throw new ArgumentException("Expected a 6-character hex value.", nameof(value));
        }

        return Windows.UI.Color.FromArgb(
            0xFF,
            Convert.ToByte(hex.Substring(0, 2), 16),
            Convert.ToByte(hex.Substring(2, 2), 16),
            Convert.ToByte(hex.Substring(4, 2), 16));
    }

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, ShowWindowCommands nCmdShow);

    private enum ShowWindowCommands
    {
        Hide = 0,
        Restore = 9,
    }
}
