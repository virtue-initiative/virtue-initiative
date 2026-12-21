mod capture;
mod config;
mod daemon;
mod style;
mod tray;

use std::fs;
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use std::process::Command;
use std::process::ExitCode;
use std::process::Stdio;

use anyhow::{Context, Result};
use clap::{Args, CommandFactory, Parser, Subcommand};
use clap_complete::Shell;
#[cfg(debug_assertions)]
use virtue_core::ScreenshotSkipReason;
use virtue_core::api::DeviceLink;
use virtue_core::ipc::ClientController;
use virtue_core::{
    AnnouncementLevel, ErrorCode, Reply, ReportHooks, Request, ScreenshotHooks, ServiceStatus,
    StatusHeadline, StatusSkipReason, Upload, UploadKind,
};

use crate::capture::{CaptureBackend, LinuxPlatformHooks, detect_backend, probe_backend};
use crate::config::{
    ClientPaths, STOP_REQUEST, default_device_name, load_service_status, reply_or_error, request,
};

const BUILD_LABEL: &str = virtue_core::BUILD_LABEL;
/// The default server's web app. Partners are managed there, not from this
/// client. A self-hosted server names its own (CLIENT-034).
const DEFAULT_WEB_APP_URL: &str = "https://app.virtueinitiative.org";

/// Short summary of what this client captures, printed after login and at the end of
/// `virtue status`. The full list lives on the linked help page; keep both in step with what
/// the code actually does (CORE-003, CORE-004).
const MONITORING_SUMMARY: &[&str] = &[
    "Virtue takes a screenshot of all your screens about every 5 minutes.",
    "Screenshots are blurred, have text blacked out, and can only be seen by you and your partners.",
];
const MONITORING_HELP_URL: &str = "https://virtueinitiative.org/help/what-virtue-monitors/linux";

fn print_monitoring_summary() {
    println!("{}", style::heading("What Virtue monitors"));
    for line in MONITORING_SUMMARY {
        println!("  {line}");
    }
    println!("  Learn more: {}", style::link(MONITORING_HELP_URL));
}

/// Prints a yellow "warning:" line, matching the `error:` prefix.
fn print_warning(message: &str) {
    println!("{} {message}", style::warn("warning:"));
}

#[derive(Debug, Parser)]
#[command(name = "virtue")]
#[command(about = "Virtue Linux client")]
#[command(version = BUILD_LABEL)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    #[command(about = "Log in and register this Linux device")]
    Login {
        /// Create an account instead of signing in to one you have
        #[arg(long)]
        create_account: bool,
        /// Only print the addresses, without opening a browser
        #[arg(long)]
        no_browser: bool,
        #[arg(long)]
        device_name: Option<String>,
        /// Sign in to a self-hosted Virtue server at this address instead of the default
        #[arg(long, value_name = "URL")]
        server: Option<String>,
    },
    #[command(about = "Log out and disable monitoring on this device")]
    Logout {
        #[arg(long)]
        yes: bool,
    },
    #[command(about = "Run or control the background monitoring daemon")]
    Daemon {
        #[command(subcommand)]
        command: Option<DaemonCommands>,
    },
    #[command(about = "Show whether monitoring is working")]
    Status {
        /// Also show account, queue, capture and error details.
        #[arg(long)]
        full: bool,
        /// Show everything --full does, plus settings, paths and logs.
        #[arg(long)]
        advanced: bool,
        /// Print every field as JSON.
        #[arg(long)]
        json: bool,
    },
    #[command(about = "Print a shell completion script")]
    Completions {
        #[arg(value_enum)]
        shell: Shell,
    },
    #[command(about = "Developer-only commands for test logs and batch uploads")]
    Dev {
        #[command(subcommand)]
        command: DevCommands,
    },
    #[command(
        name = "test-screenshot",
        about = "Take a screenshot in 10 seconds and upload it, same as Test Screenshot on other platforms"
    )]
    ForceScreenshot,
    #[command(about = "Report an issue to the Virtue Initiative team")]
    ReportIssue {
        /// Skips the interactive prompt; the report is submitted as-is.
        #[arg(long)]
        message: Option<String>,
        #[arg(long)]
        contact_email: Option<String>,
        /// Skips the "here's what will be sent" confirmation prompt.
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
enum DaemonCommands {
    #[command(about = "Start the user service via systemd")]
    Start,
    #[command(about = "Stop the user service via systemd and mark it as user-requested")]
    Stop {
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
enum DevCommands {
    #[command(about = "Upload a developer log immediately")]
    UploadLog(DeveloperEventArgs),
    #[command(about = "Queue a developer log into the next encrypted batch")]
    AddLog(DeveloperEventArgs),
    #[cfg(debug_assertions)]
    #[command(about = "Queue a log of any type into the next batch (debug builds only)")]
    Send(SendLogArgs),
}

/// Args for `dev send` — lets developers emit any log type to exercise the
/// web app's icons/titles. Debug builds only.
#[cfg(debug_assertions)]
#[derive(Debug, Args)]
struct SendLogArgs {
    /// Log type to emit. Use `all` to queue one of every type.
    #[arg(long = "type", value_name = "TYPE")]
    log_type: String,
    /// Skip reason (snake_case) when --type screenshot_skipped, e.g. static_screen.
    #[arg(long)]
    reason: Option<String>,
    /// Message body when --type alert.
    #[arg(long)]
    message: Option<String>,
    /// Title when --type dev.
    #[arg(long)]
    title: Option<String>,
    /// Details when --type dev.
    #[arg(long)]
    details: Option<String>,
    #[arg(long, default_value_t = 0.5_f32, value_parser = parse_risk)]
    risk: f32,
}

#[derive(Debug, Args)]
struct DeveloperEventArgs {
    #[arg(long, default_value_t = 0.5_f32, value_parser = parse_risk)]
    risk: f32,
    #[arg(long)]
    title: Option<String>,
    #[arg(long)]
    details: Option<String>,
}

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("{} {err:#}", style::error_prefix());
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<()> {
    let cli = Cli::parse();

    // CLIENT-036: completion needs only the command definition, so print it
    // before any config or state is touched. No daemon or login is involved.
    if let Commands::Completions { shell } = &cli.command {
        print_completions(*shell);
        return Ok(());
    }

    // The daemon logs to the journal; every other command logs to stderr,
    // and only when asked to (CLIENT-017).
    if !matches!(cli.command, Commands::Daemon { command: None }) {
        init_command_logging();
    }

    let paths = ClientPaths::discover()?;
    paths.ensure_dirs()?;

    match cli.command {
        Commands::Login {
            create_account,
            no_browser,
            device_name,
            server,
        } => tokio::task::block_in_place(|| {
            login(paths, create_account, no_browser, device_name, server)
        }),
        Commands::Logout { yes } => tokio::task::block_in_place(|| logout(paths, yes)),
        Commands::Daemon { command } => daemon_command(paths, command).await,
        Commands::Status {
            full,
            advanced,
            json,
        } => {
            let detail = if advanced {
                StatusDetail::Advanced
            } else if full {
                StatusDetail::Full
            } else {
                StatusDetail::Summary
            };
            tokio::task::block_in_place(|| status(paths, detail, json))
        }
        Commands::Dev { command } => tokio::task::block_in_place(|| dev(paths, command)),
        Commands::ForceScreenshot => tokio::task::block_in_place(|| force_screenshot(paths)),
        Commands::ReportIssue {
            message,
            contact_email,
            yes,
        } => tokio::task::block_in_place(|| report_issue(paths, message, contact_email, yes)),
        Commands::Completions { .. } => unreachable!("completion handled before path setup"),
    }
}

/// CLIENT-036: generate from the same `Cli` definition the parser uses, so new
/// commands and flags are completed without editing a hand-written script.
fn print_completions(shell: Shell) {
    let mut command = Cli::command();
    // Instance builds install a differently named binary (CLIENT-002). The
    // script must complete that name, not clap's hard-coded command name.
    let invoked_as = std::env::args_os().next().unwrap_or_default();
    let bin_name = Path::new(&invoked_as)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| command.get_name().to_string());
    clap_complete::generate(shell, &mut command, bin_name, &mut io::stdout());
}

/// CLIENT-017: a command's logs, such as the code and details of a failed
/// request (CLIENT-015), go to stderr only when `RUST_LOG` is set, so they
/// never get in the way of the command's own output.
fn init_command_logging() {
    let Ok(filter) = tracing_subscriber::EnvFilter::try_from_default_env() else {
        return;
    };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(io::stderr)
        .without_time()
        .try_init();
}

async fn daemon_command(paths: ClientPaths, command: Option<DaemonCommands>) -> Result<()> {
    match command {
        None => daemon::run_daemon(&paths).await,
        Some(DaemonCommands::Start) => tokio::task::block_in_place(|| daemon_start(paths)),
        Some(DaemonCommands::Stop { yes }) => {
            tokio::task::block_in_place(|| daemon_stop(paths, yes))
        }
    }
}

fn login(
    paths: ClientPaths,
    create_account: bool,
    no_browser: bool,
    device_name: Option<String>,
    server: Option<String>,
) -> Result<()> {
    // CLIENT-034: an empty address fails before any request, rather than
    // quietly signing in to the default server.
    if server.as_deref().is_some_and(|s| s.trim().is_empty()) {
        anyhow::bail!("Server address is required");
    }

    // Resolve the device name: use the flag if given, otherwise prompt
    // interactively with the hostname as the blank-accepts default.
    let default_name = default_device_name();
    let device_name = match device_name {
        Some(name) => name,
        None => {
            let mut rl = rustyline::DefaultEditor::new()?;
            let entered = rl.readline(&format!("Device name [{default_name}]: "))?;
            let entered = entered.trim();
            if entered.is_empty() {
                default_name
            } else {
                entered.to_string()
            }
        }
    };

    let start = Request::StartLink {
        device_name: Some(device_name.clone()),
        server: server.clone(),
    };
    let Reply::LinkStarted { link } = reply_or_error(request(&paths, start), "start login")? else {
        anyhow::bail!("unexpected reply to starting a login");
    };
    print_link(&link);
    if !no_browser && in_graphical_session() {
        open_in_browser(if create_account {
            &link.signup_url
        } else {
            &link.link_url
        });
    }
    println!();
    println!("Waiting for you to finish in the browser...");

    let input = watch_input();
    let pause = Duration::from_secs(link.poll_interval_seconds.max(1));
    let device_id = wait_for_approval(
        link.expires_at_ms,
        |paused| {
            let typed = if paused {
                input.recv().ok()
            } else {
                input.recv_timeout(pause).ok()
            };
            match typed {
                Some(Input::End) => Err(anyhow::anyhow!("Login cancelled.")),
                Some(Input::Enter) | None => Ok(now_ms()),
            }
        },
        || {
            let finish = Request::FinishLink {
                device_code: link.device_code.clone(),
                device_name: Some(device_name.clone()),
                server: server.clone(),
                app_transaction_id: None,
            };
            request(&paths, finish)
        },
        |message| {
            // With no terminal, nobody can press Enter.
            if !io::stdin().is_terminal() {
                anyhow::bail!("{message}");
            }
            println!("{}", style::warn(message));
            println!("Press Enter to check if approved.");
            Ok(())
        },
    )?;
    let status = load_service_status(&paths);
    let partners_url = status
        .as_ref()
        .map(|status| web_app_link(status, "/partners"))
        .unwrap_or_else(|_| format!("{DEFAULT_WEB_APP_URL}/partners"));

    let probe = probe_backend();
    println!();
    if probe.captured_ok {
        println!("{}", style::good(&probe.guidance));
    } else {
        println!("{}", style::warn(&probe.guidance));
    }
    println!("{} Device id: {device_id}", style::good("Logged in."));
    println!(
        "Add partners on the Virtue website. Open {} and select \"Invite partner\".",
        style::link(&partners_url)
    );
    if let Some(reminder) = status.ok().as_ref().and_then(confirm_email_reminder) {
        println!("{reminder}");
    }
    if !probe.captured_ok {
        print_warning(
            "capture is not yet working; service will run and log missed captures until fixed.",
        );
    }
    println!();
    print_monitoring_summary();

    Ok(())
}

/// The addresses and code that finish a sign-in (CLIENT-004).
fn print_link(link: &DeviceLink) {
    println!();
    println!("To sign in, open:");
    println!("  {}", style::link(&link.link_url));
    println!("To create an account, open:");
    println!("  {}", style::link(&link.signup_url));
    println!(
        "Or open {} on another device and enter the code {}.",
        style::link(&link.enter_url),
        style::heading(&link.user_code)
    );
}

fn in_graphical_session() -> bool {
    ["WAYLAND_DISPLAY", "DISPLAY"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
}

/// Best-effort: the address is already printed, so a desktop with no browser
/// to open only costs the user a copy and paste.
fn open_in_browser(url: &str) {
    let opened = Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    if let Err(err) = opened {
        tracing::warn!(error = %err, "could not open a browser");
    }
}

enum Input {
    Enter,
    End,
}

/// Sends each Enter, and Ctrl+D as the end (CLIENT-004). Ctrl+C needs no help:
/// it ends the process. Piped input ends at once, so only a terminal counts.
fn watch_input() -> mpsc::Receiver<Input> {
    let (typed, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        if io::stdin().is_terminal() {
            while io::stdin().read_line(&mut String::new()).unwrap_or(0) > 0 {
                let _ = typed.send(Input::Enter);
            }
            let _ = typed.send(Input::End);
        } else {
            // Keeps the channel open, so `recv_timeout` still waits.
            loop {
                std::thread::park();
            }
        }
    });
    receiver
}

const LINK_EXPIRED: &str = "The sign-in code expired. Start again.";

/// How long errors in a row are asked through before login stops asking by itself.
const FAILING_LIMIT_MS: i64 = 120_000;

/// Asks `finish` for the result until the device is signed in or the link ends,
/// and returns the new device's id (CORE-036). `pause` waits before each
/// question and returns the time, or an error to give up. Once errors have gone
/// on too long, `stuck` gets the message, and `pause` gets true: it waits for
/// the user.
fn wait_for_approval(
    expires_at_ms: i64,
    mut pause: impl FnMut(bool) -> Result<i64>,
    mut finish: impl FnMut() -> Reply,
    mut stuck: impl FnMut(&str) -> Result<()>,
) -> Result<String> {
    let mut failing_since = None;
    let mut paused = false;
    loop {
        let now_ms = pause(paused)?;
        match finish() {
            Reply::LoggedIn { device_id } => return Ok(device_id),
            Reply::Error(error) if error.code == "link_pending" => {
                failing_since = None;
                paused = false;
            }
            Reply::Error(error) if error.code != "link_expired" => {
                if now_ms >= expires_at_ms {
                    anyhow::bail!(LINK_EXPIRED);
                }
                if error.is(ErrorCode::CannotReachServer) {
                    failing_since = None;
                    paused = false;
                } else if now_ms - *failing_since.get_or_insert(now_ms) >= FAILING_LIMIT_MS {
                    paused = true;
                    stuck(&error.message)?;
                }
            }
            reply => {
                reply_or_error(reply, "login")?;
                anyhow::bail!("unexpected reply to login");
            }
        }
    }
}

/// CLIENT-040: the reminder, while the account's email is not confirmed.
fn confirm_email_reminder(status: &ServiceStatus) -> Option<String> {
    let email = status.account_email.as_deref()?;
    (status.is_authenticated && status.email_unconfirmed == Some(true)).then(|| {
        format!(
            "{} Open the link we sent to {email}. To get it again, go to {}.",
            style::warn("Confirm your email."),
            style::link(&web_app_link(status, "/settings"))
        )
    })
}

fn logout(paths: ClientPaths, yes: bool) -> Result<()> {
    print_warning(
        "signing out will deactivate this device and stop monitoring. Anyone monitoring you may \
         be alerted. Signing back in restores this device and alerts them again.",
    );

    if !yes && !prompt_yes_no("Continue logout?", false)? {
        println!("Logout cancelled.");
        return Ok(());
    }

    reply_or_error(request(&paths, Request::Logout), "logout")?;

    println!(
        "{} Monitoring is disabled on this device until you run {}.",
        style::good("Logged out."),
        style::link("`virtue login`")
    );
    Ok(())
}

fn report_issue(
    paths: ClientPaths,
    message: Option<String>,
    contact_email: Option<String>,
    yes: bool,
) -> Result<()> {
    // `--message` or `--yes` means the caller isn't here to be warned (CLIENT-016).
    let warn_without_email = message.is_none() && !yes;
    let message = match message {
        Some(message) => message,
        None => {
            let mut rl = rustyline::DefaultEditor::new()?;
            rl.readline("Describe the issue: ")?
        }
    };
    let message = message.trim().to_string();
    if message.is_empty() {
        println!("No message entered; nothing was sent.");
        return Ok(());
    }

    // Read from the saved state when the daemon is down (CLIENT-016).
    let signed_in = load_service_status(&paths).is_ok_and(|status| status.is_authenticated);

    let contact_email = match contact_email {
        Some(email) => Some(email),
        None if signed_in => None,
        None => {
            let mut rl = rustyline::DefaultEditor::new()?;
            let mut entered = rl.readline("Contact email (optional, press Enter to skip): ")?;
            while warn_without_email && entered.trim().is_empty() {
                println!("We can't reply to you without your email address.");
                if !prompt_yes_no("Add email?", true)? {
                    break;
                }
                entered = rl.readline("Contact email: ")?;
            }
            let entered = entered.trim();
            (!entered.is_empty()).then(|| entered.to_string())
        }
    };

    // What the core will attach (CORE-030), so the summary can say how big.
    let platform_details = LinuxReport.platform_details();
    let logs = LinuxReport
        .recent_logs()
        .map(|logs| virtue_core::logging::log_attachment(&logs));

    println!(
        "{}",
        style::heading("This report will be sent to the Virtue Initiative team and will include:")
    );
    println!("  - Your message: \"{message}\"");
    if let Some(email) = &contact_email {
        println!("  - Your contact email: {email}");
    }
    println!("  - Platform details: {platform_details}");
    if signed_in {
        println!("  - This device's identity and your account email (you're logged in)");
    }
    match &logs {
        Some(logs) => println!(
            "  - The last two days of this device's operational logs ({} KB) from \
             `journalctl --user -u {}`: diagnostic entries only (errors, capture/upload status) \
             — no screenshots or screenshot content, and no window titles.",
            logs.len().div_ceil(1024),
            service_name(),
        ),
        None => println!("  - (no logs found to attach)"),
    }

    if !yes && !prompt_yes_no("Send this report?", true)? {
        println!("Report cancelled.");
        return Ok(());
    }

    let report = Request::ReportIssue {
        message,
        contact_email,
        include_logs: true,
    };
    reply_or_error(request(&paths, report), "report an issue")?;

    println!(
        "{}",
        style::good("Thanks. Your report was sent to the Virtue Initiative team.")
    );
    Ok(())
}

/// The `journalctl` arguments for a report's log attachment: the service's
/// journal for the last two days (CLIENT-016).
fn journal_args(service: &str) -> Vec<String> {
    [
        "--user",
        "-u",
        service,
        "--since",
        "-2 days",
        "--no-pager",
        "-o",
        "short-iso",
    ]
    .map(String::from)
    .to_vec()
}

/// What Linux adds to Report an Issue (CORE-030, CLIENT-016). The daemon
/// and the CLI both use it, so a report sent while the daemon is down carries
/// the same.
pub struct LinuxReport;

impl ReportHooks for LinuxReport {
    fn platform_details(&self) -> String {
        linux_platform_details()
    }

    fn recent_logs(&self) -> Option<Vec<u8>> {
        recent_logs()
    }
}

/// Best-effort last two days of this device's `virtue` user-service logs, as
/// `journalctl` prints them. The core redacts and trims them.
fn recent_logs() -> Option<Vec<u8>> {
    let output = Command::new("journalctl")
        .args(journal_args(&service_name()))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;

    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }
    Some(output.stdout)
}

/// A page of the web app, on the signed-in server's own web app when it named
/// one (CLIENT-034).
fn web_app_link(status: &ServiceStatus, path: &str) -> String {
    let base = status.web_app_url.as_deref().unwrap_or(DEFAULT_WEB_APP_URL);
    format!("{base}{path}")
}

/// Best-effort OS description for `platform_details`: kernel release plus
/// `/etc/os-release`'s NAME/VERSION, e.g. "Linux 6.8.0-60-lowlatency;
/// Ubuntu 24.04.1 LTS".
fn linux_platform_details() -> String {
    let kernel = Command::new("uname")
        .arg("-r")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let os_release = fs::read_to_string("/etc/os-release")
        .ok()
        .map(|contents| parse_os_release(&contents));

    let mut parts = Vec::new();
    if let Some(kernel) = kernel {
        parts.push(format!("Linux {kernel}"));
    }
    if let Some((name, version)) = os_release {
        match (name, version) {
            (Some(name), Some(version)) => parts.push(format!("{name} {version}")),
            (Some(name), None) => parts.push(name),
            (None, _) => {}
        }
    }

    if parts.is_empty() {
        "unknown".to_string()
    } else {
        parts.join("; ")
    }
}

/// Parses `NAME=`/`VERSION=` out of `/etc/os-release` (each value optionally
/// double-quoted, per the os-release(5) format).
fn parse_os_release(contents: &str) -> (Option<String>, Option<String>) {
    let mut name = None;
    let mut version = None;
    for line in contents.lines() {
        if let Some(value) = line.strip_prefix("NAME=") {
            name = Some(value.trim_matches('"').to_string());
        } else if let Some(value) = line.strip_prefix("VERSION=") {
            version = Some(value.trim_matches('"').to_string());
        }
    }
    (name, version)
}

/// Formats a UTC-ms timestamp as a local-time string plus a relative age,
/// which is what actually answers "is this thing working right now?".
fn format_timestamp(now_ms: i64, ms: i64) -> String {
    let secs = ms / 1000;
    let stamp = chrono::DateTime::from_timestamp(secs, 0)
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format("%Y-%m-%d %H:%M:%S")
                .to_string()
        })
        .unwrap_or_else(|| ms.to_string());
    format!("{stamp} ({})", format_age(now_ms - ms))
}

/// The relative age of CLIENT-007: one unit under an hour, two after, rounded
/// down, without a second unit of zero.
fn format_age(delta_ms: i64) -> String {
    if delta_ms < 0 {
        return "in the future".to_string();
    }
    let secs = delta_ms / 1000;
    let (major, minor) = match secs {
        0..=59 => return format!("{secs}s ago"),
        60..=3599 => return format!("{}m ago", secs / 60),
        3600..=86_399 => (
            format!("{}h", secs / 3600),
            format!("{}m", secs % 3600 / 60),
        ),
        _ => (
            format!("{}d", secs / 86_400),
            format!("{}h", secs % 86_400 / 3600),
        ),
    };
    if minor.starts_with('0') {
        format!("{major} ago")
    } else {
        format!("{major} {minor} ago")
    }
}

fn skip_reason_label(reason: &StatusSkipReason) -> &'static str {
    match reason {
        StatusSkipReason::StaticScreen => "screen unchanged since the last upload",
        StatusSkipReason::LockedOrScreensaver => "screen locked or screensaver active",
        StatusSkipReason::CaptureFailed => "capture failed",
    }
}

fn log_command() -> String {
    format!("journalctl --user -u {} --since -1h", service_name())
}

/// How much `virtue status` prints (CLIENT-020).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StatusDetail {
    Summary,
    Full,
    Advanced,
}

fn status(paths: ClientPaths, detail: StatusDetail, json: bool) -> Result<()> {
    // Every field below comes from `load_service_status` — the shared
    // `status::build` (CORE-010), which already folds in the compile-time
    // config — so there is nothing for this command to assemble itself.
    let status = load_service_status(&paths)?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    // Both probe the session (D-Bus, systemctl), so only the views that show
    // them call these.
    let backend = || {
        detect_backend().map(|backend| match backend {
            CaptureBackend::Wayland => "wayland",
            CaptureBackend::X11 => "x11",
        })
    };
    let service_active = || is_user_service_active().unwrap_or(false);

    if json {
        let mut value = serde_json::to_value(&status)?;
        if let Some(object) = value.as_object_mut() {
            // Linux-only extras, alongside the shared `ServiceStatus` fields
            // every platform's status page renders (CORE-010).
            object.insert("backend".into(), backend().unwrap_or("<unknown>").into());
            object.insert("service_name".into(), service_name().into());
            object.insert("service_active".into(), service_active().into());
            object.insert(
                "state_dir".into(),
                paths.state_dir.display().to_string().into(),
            );
            object.insert("log_command".into(), log_command().into());
            // Retained for compatibility with anything parsing the older
            // key names this command printed.
            object.insert("logged_in".into(), status.is_authenticated.into());
            object.insert("running".into(), status.is_running.into());
            object.insert("base_api_url".into(), status.api_base_url.clone().into());
        }
        println!("{}", serde_json::to_string_pretty(&value)?);
        return Ok(());
    }

    let headline = status_headline(&status);
    let painted = match headline.tone {
        Tone::Good => style::good(headline.text),
        Tone::Warn => style::warn(headline.text),
        Tone::Bad => style::bad(headline.text),
    };
    println!("{}", style::heading(&painted));
    // CLIENT-033. Signing out clears it with the rest of the state.
    if let Some(announcement) = &status.announcement {
        let label = match announcement.level {
            AnnouncementLevel::Info => style::dim("Note:"),
            AnnouncementLevel::Warning => style::warn("Important:"),
            AnnouncementLevel::Urgent => style::bad("Important:"),
        };
        println!("{label} {}", announcement.message);
        if let Some(url) = &announcement.url {
            println!("{}", style::link(url));
        }
    }
    if let Some(reminder) = confirm_email_reminder(&status) {
        println!("{reminder}");
    }
    let print_fix = || {
        if !headline.fix_commands.is_empty() {
            let commands: Vec<String> = headline
                .fix_commands
                .iter()
                .map(|command| style::link(&format!("`{command}`")))
                .collect();
            println!(
                "Run {} to {}.",
                commands.join(", then "),
                headline.fix_purpose
            );
        }
    };

    let row = |label: &str, value: &str| {
        println!(
            "  {} {value}",
            style::dim(&format!("{:<21}", format!("{label}:")))
        );
    };

    if detail == StatusDetail::Summary {
        if let Some(email) = &status.account_email
            && status.is_authenticated
        {
            row("signed in as", email);
        }
        row(
            "last screenshot",
            &status
                .last_screenshot_at_ms
                .map(|ms| format_age(now_ms - ms))
                .unwrap_or_else(|| "None yet".to_string()),
        );
        row("waiting to upload", &status.pending_batch_count.to_string());
        let errors = status.recent_errors.len();
        row(
            "recent errors",
            &if errors == 0 {
                "None".to_string()
            } else {
                style::bad(&errors.to_string())
            },
        );
        println!();
        print_fix();
        println!("Run {} for details.", style::link("`virtue status --full`"));
        return Ok(());
    }

    print_fix();

    let none = style::dim("<none>");
    let unknown = style::dim("<unknown>");
    let yes_no = |value: bool| {
        if value {
            style::good("yes")
        } else {
            style::bad("no")
        }
    };
    let section = |title: &str| {
        println!();
        println!("{}", style::heading(title));
    };
    let timestamp =
        |value: Option<i64>| value.map_or_else(|| none.clone(), |ms| format_timestamp(now_ms, ms));

    section("Account");
    row("signed in", &yes_no(status.is_authenticated));
    row("email", status.account_email.as_deref().unwrap_or(&none));
    row(
        "device name",
        status.device_name.as_deref().unwrap_or(&none),
    );
    row(
        "partners",
        &status
            .partner_count
            .map(|count| count.to_string())
            .unwrap_or_else(|| unknown.clone()),
    );
    row(
        "add partners at",
        &style::link(&web_app_link(&status, "/partners")),
    );

    section("Queues");
    row("waiting in batch", &status.pending_batch_count.to_string());
    row("last batch upload", &timestamp(status.last_batch_at_ms));

    section("Capture");
    row("daemon running", &yes_no(status.is_running));
    row("last loop", &timestamp(status.last_loop_at_ms));
    row(
        "last attempt",
        &timestamp(status.last_screenshot_attempt_at_ms),
    );
    row("last screenshot", &timestamp(status.last_screenshot_at_ms));
    row(
        "last skip reason",
        &status
            .last_skip_reason
            .as_ref()
            .map(|reason| style::warn(skip_reason_label(reason)))
            .unwrap_or_else(|| none.clone()),
    );
    row("capture backend", backend().unwrap_or(&unknown));

    section("Recent errors");
    if status.recent_errors.is_empty() {
        println!("  {}", style::dim("(none)"));
    } else {
        for error in status.recent_errors.iter().take(5) {
            println!(
                "  {} {} {}",
                style::dim(&format_timestamp(now_ms, error.at_ms)),
                style::warn(&format!("[{}]", error.context)),
                style::bad(&error.message)
            );
        }
    }

    if detail == StatusDetail::Full {
        println!();
        println!(
            "Run {} for settings, paths and logs.",
            style::link("`virtue status --advanced`")
        );
        println!();
        print_monitoring_summary();
        return Ok(());
    }

    section("Advanced");
    row("device id", status.device_id.as_deref().unwrap_or(&none));
    row("api url", &status.api_base_url);
    row(
        "capture interval",
        &format!("{}s", status.capture_interval_seconds),
    );
    row("batch window", &format!("{}s", status.batch_window_seconds));
    row(
        "systemd service",
        &format!(
            "{} ({})",
            service_name(),
            if service_active() {
                style::good("active")
            } else {
                style::bad("inactive")
            }
        ),
    );
    row("state dir", &paths.state_dir.display().to_string());
    row("logs", &style::link(&log_command()));

    println!();
    print_monitoring_summary();

    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
enum Tone {
    Good,
    Warn,
    Bad,
}

#[derive(Debug, PartialEq, Eq)]
struct Headline {
    text: &'static str,
    tone: Tone,
    /// The commands that fix this state, in order; empty if there is nothing to fix.
    fix_commands: &'static [&'static str],
    /// What running them does, ending the "Run …" line.
    fix_purpose: &'static str,
}

/// The one-line monitoring state `virtue status` opens with (CLIENT-006).
/// The core picks the row (CORE-010); only "Monitoring stopped" is ours, since
/// a daemon that is not running cannot report it.
fn status_headline(status: &ServiceStatus) -> Headline {
    let row = status.headline;
    let headline = |text, tone| Headline {
        text,
        tone,
        fix_commands: &[],
        fix_purpose: "fix this",
    };
    match row {
        StatusHeadline::SignedOut => Headline {
            // `virtue login` talks to the daemon, so start it first if needed.
            fix_commands: if status.is_running {
                &["virtue login"]
            } else {
                &["virtue daemon start", "virtue login"]
            },
            ..headline("Signed out", Tone::Bad)
        },
        StatusHeadline::Paused => Headline {
            fix_commands: &["virtue daemon start"],
            // A pause is the user's choice, not a fault (CLIENT-020).
            fix_purpose: "resume monitoring",
            ..headline("Monitoring paused", Tone::Bad)
        },
        _ if !status.is_running => Headline {
            fix_commands: &["virtue daemon start"],
            ..headline("Monitoring stopped", Tone::Bad)
        },
        StatusHeadline::NeedsAttention => headline("Monitoring needs attention", Tone::Bad),
        StatusHeadline::Active => headline("Monitoring active", Tone::Good),
        StatusHeadline::Waiting => headline("Waiting for the first screenshot", Tone::Warn),
    }
}

fn service_name() -> String {
    match config::INSTANCE {
        Some(n) if !n.is_empty() => format!("virtue-{n}.service"),
        _ => "virtue.service".to_string(),
    }
}

/// How long `virtue daemon start` waits for a daemon it just started to
/// answer: its startup settings refresh can wait on the network first.
const DAEMON_START_WAIT: Duration = Duration::from_secs(30);

/// Starts the service if needed, then resumes monitoring the user paused
/// (CLIENT-011): starting the service no longer resumes anything on its own
/// (CORE-033).
fn daemon_start(paths: ClientPaths) -> Result<()> {
    let svc = service_name();
    if !is_user_service_active()? {
        run_systemctl_user(["start", &svc])?;
        println!("{}", style::good(&format!("Started {svc}.")));
    }

    let sock = paths.state_dir.join("daemon.sock");
    let mut client = connect_within(&sock, DAEMON_START_WAIT)
        .map_err(|err| reply_or_error(Reply::failed(&err), "connect to the daemon").unwrap_err())?;
    let mut ask = |request: Request, what| {
        let reply = client
            .request(&request)
            .unwrap_or_else(|err| Reply::failed(&err));
        reply_or_error(reply, what)
    };
    let status = match ask(Request::Status, "read status")? {
        Reply::Status { status } => status,
        other => anyhow::bail!("unexpected reply to status: {other:?}"),
    };
    if status.monitoring_stopped {
        ask(Request::NoteUserStart, "resume monitoring")?;
        println!("{}", style::good("Monitoring resumed."));
    } else if status.is_authenticated {
        println!("Monitoring is already running.");
    }
    Ok(())
}

/// Connects to the daemon, retrying until `wait` has passed, for a daemon
/// that is still starting up.
fn connect_within(sock: &Path, wait: Duration) -> virtue_core::CoreResult<ClientController> {
    let deadline = Instant::now() + wait;
    loop {
        match ClientController::connect(sock) {
            Ok(client) => return Ok(client),
            Err(err) if Instant::now() >= deadline => return Err(err),
            Err(_) => std::thread::sleep(Duration::from_millis(250)),
        }
    }
}

/// Records a user stop (CLIENT-011). The daemon keeps running, paused, and
/// does nothing until `virtue daemon start` resumes it (CORE-033), so a
/// service manager never sees it exit.
fn daemon_stop(paths: ClientPaths, yes: bool) -> Result<()> {
    let svc = service_name();
    if !is_user_service_active()? {
        println!("{svc} is already stopped.");
        return Ok(());
    }

    let status = load_service_status(&paths)?;
    if let Some(refusal) = stop_refusal(&status) {
        println!("{refusal}");
        return Ok(());
    }

    print_warning("stopping the daemon will alert people monitoring you.");

    if !yes && !prompt_yes_no("Continue stopping the daemon?", false)? {
        println!("Daemon stop cancelled.");
        return Ok(());
    }

    // The daemon replies only once the stop is saved (CORE-011), and fails
    // when it was not, leaving monitoring running (CLIENT-011). The daemon
    // keeps running, paused, so the service is left as it is.
    let stop = Request::NoteUserStop {
        source: "cli_daemon_stop".to_string(),
    };
    reply_or_error(request(&paths, stop), STOP_REQUEST)?;

    println!(
        "{}",
        style::good("Monitoring paused. Run `virtue daemon start` to resume.")
    );
    Ok(())
}

/// Why `virtue daemon stop` has nothing to stop, if it hasn't: signed out
/// there is no monitoring, and a pause is already a stop (CLIENT-011).
fn stop_refusal(status: &ServiceStatus) -> Option<&'static str> {
    if !status.is_authenticated {
        Some("Not signed in, so there is no monitoring to pause.")
    } else if status.monitoring_stopped {
        Some("Monitoring is already paused.")
    } else {
        None
    }
}

fn is_user_service_active() -> Result<bool> {
    let svc = service_name();
    let status = Command::new("systemctl")
        .args(["--user", "is-active", "--quiet", &svc])
        .status()
        .with_context(|| format!("failed to query {svc} status with systemctl --user"))?;

    match status.code() {
        Some(0) => Ok(true),
        Some(3) => Ok(false),
        _ => Err(anyhow::anyhow!(
            "systemctl --user is-active --quiet {svc} exited with status {}",
            status
                .code()
                .map(|value| value.to_string())
                .unwrap_or_else(|| "<signal>".to_string())
        )),
    }
}

fn run_systemctl_user<const N: usize>(args: [&str; N]) -> Result<()> {
    let output = Command::new("systemctl")
        .arg("--user")
        .args(args)
        .output()
        .with_context(|| format!("failed to run `systemctl --user {}`", args.join(" ")))?;

    if output.status.success() {
        return Ok(());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let details = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        "no diagnostic output".to_string()
    };

    Err(anyhow::anyhow!(
        "`systemctl --user {}` failed: {}",
        args.join(" "),
        details
    ))
}

fn dev(paths: ClientPaths, command: DevCommands) -> Result<()> {
    match command {
        DevCommands::UploadLog(args) => dev_upload_log(paths, args),
        DevCommands::AddLog(args) => dev_add_log(paths, args),
        #[cfg(debug_assertions)]
        DevCommands::Send(args) => dev_send(paths, args),
    }
}

/// Builds the `UploadKind` for a single `dev send` log type. Returns `None` for
/// `screenshot` (handled separately) and errors on unknown types/kinds.
#[cfg(debug_assertions)]
fn build_send_kind(args: &SendLogArgs) -> Result<UploadKind> {
    let parse_enum = |value: &str| -> Result<serde_json::Value> {
        Ok(serde_json::Value::String(value.to_string()))
    };
    match args.log_type.as_str() {
        "user_stop" => Ok(UploadKind::UserStop),
        "screenshot_missed" => Ok(UploadKind::ScreenshotMissed),
        "system_login" => Ok(UploadKind::SystemLogin { utc_ms: now_ms() }),
        "system_logout" => Ok(UploadKind::SystemLogout { utc_ms: now_ms() }),
        "alert" => Ok(UploadKind::Alert {
            message: args
                .message
                .clone()
                .unwrap_or_else(|| "Developer test alert".to_string()),
        }),
        "screenshot_skipped" => {
            let reason = args.reason.as_deref().unwrap_or("static_screen");
            let reason: ScreenshotSkipReason = serde_json::from_value(parse_enum(reason)?)
                .with_context(|| format!("unknown screenshot skip reason: {reason}"))?;
            Ok(UploadKind::ScreenshotSkipped { reason })
        }
        "capture_failed" => Ok(UploadKind::CaptureFailed),
        "dev" => Ok(UploadKind::Dev {
            title: args
                .title
                .clone()
                .unwrap_or_else(|| "Developer CLI log".to_string()),
            details: args.details.clone(),
        }),
        other => anyhow::bail!(
            "unsupported --type {other:?} (expected: user_stop, screenshot_missed, system_login, system_logout, screenshot_skipped, alert, capture_failed, dev, screenshot, or all)"
        ),
    }
}

/// Current UTC time in milliseconds.
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Every concrete log variant `dev send --all` queues — one per web log icon.
#[cfg(debug_assertions)]
fn all_send_kinds() -> Vec<UploadKind> {
    let skips = [
        ScreenshotSkipReason::StaticScreen,
        ScreenshotSkipReason::LockedOrScreensaver,
    ]
    .into_iter()
    .map(|reason| UploadKind::ScreenshotSkipped { reason });
    let utc_ms = now_ms();
    skips
        .chain([
            UploadKind::UserStop,
            UploadKind::Alert {
                message: "Developer test alert".to_string(),
            },
            UploadKind::CaptureFailed,
            UploadKind::Dev {
                title: "Developer CLI log".to_string(),
                details: None,
            },
            UploadKind::ScreenshotMissed,
            UploadKind::SystemLogin { utc_ms },
            UploadKind::SystemLogout { utc_ms },
        ])
        .collect()
}

#[cfg(debug_assertions)]
fn dev_send(paths: ClientPaths, args: SendLogArgs) -> Result<()> {
    let kinds = if args.log_type == "all" {
        // Screenshots are excluded here: the running daemon already produces real
        // screenshots, and capture/spooling depends on the platform environment.
        // Use `dev send --type screenshot` explicitly to queue one.
        all_send_kinds()
    } else if args.log_type == "screenshot" {
        let shot = LinuxPlatformHooks::new()
            .take_screenshot()
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        vec![UploadKind::Screenshot {
            image: shot.bytes,
            content_type: shot.content_type,
            skin_detection: None,
            nsfw_detection: None,
            model_runs: None,
            images: None,
        }]
    } else {
        vec![build_send_kind(&args)?]
    };

    let count = kinds.len();
    for kind in kinds {
        queue_upload(
            &paths,
            Upload {
                risk: args.risk,
                kind,
            },
        )?;
    }

    println!(
        "Queued {count} log(s) in the next batch with risk {}. Run `virtue test-screenshot` to send them now.",
        format_risk(args.risk)
    );
    Ok(())
}

/// Queues `upload` in the running daemon's own batch/hash pipeline rather than
/// editing `event_state.json` directly: the daemon holds that state in memory
/// and rewrites the file on every tick, so a direct edit would race with (or
/// be silently clobbered by) the daemon's next write.
fn queue_upload(paths: &ClientPaths, upload: Upload) -> Result<()> {
    reply_or_error(
        request(paths, Request::QueueUpload { upload }),
        "queue developer log",
    )?;
    Ok(())
}

fn dev_upload_log(paths: ClientPaths, args: DeveloperEventArgs) -> Result<()> {
    let title = args
        .title
        .unwrap_or_else(|| "Developer CLI log".to_string());
    // risk >= 1.0 routes through the encrypted batch plus an immediate POST /d/notify.
    queue_upload(
        &paths,
        Upload {
            risk: 1.0_f32,
            kind: UploadKind::Dev {
                title,
                details: args.details,
            },
        },
    )?;

    println!(
        "Recorded immediate developer log with risk {}.",
        format_risk(args.risk)
    );
    Ok(())
}

fn dev_add_log(paths: ClientPaths, args: DeveloperEventArgs) -> Result<()> {
    let title = args
        .title
        .unwrap_or_else(|| "Developer CLI batched log".to_string());
    queue_upload(
        &paths,
        Upload {
            risk: args.risk,
            kind: UploadKind::Dev {
                title,
                details: args.details,
            },
        },
    )?;

    println!(
        "Queued developer log in the next batch with risk {}.",
        format_risk(args.risk)
    );
    Ok(())
}

/// How many seconds `test-screenshot` counts down before it captures, so the
/// user can bring up the screen they want captured (CLIENT-008).
const TEST_SCREENSHOT_DELAY_SECS: u32 = 10;

/// `reply`, or its error after CLIENT-008's "Test screenshot failed" prefix.
fn screenshot_reply(reply: Reply) -> Result<Reply> {
    reply_or_error(reply, "test screenshot").context("Test screenshot failed")
}

fn force_screenshot(paths: ClientPaths) -> Result<()> {
    // Fail now, not after the wait, when the daemon isn't running. Any
    // failure to connect counts as that (CORE-030).
    if let Err(err) = ClientController::connect(&paths.state_dir.join("daemon.sock")) {
        let not_running = Reply::error_details(
            ErrorCode::NotRunning,
            err.details().unwrap_or_else(|| err.to_string()),
        );
        return screenshot_reply(not_running).map(drop);
    }
    count_down_to_screenshot();

    println!("Screenshot uploading...");
    // The reply comes once the screenshot's batch has landed or the wait ran
    // out (CORE-030), so it says what actually happened.
    let reply = screenshot_reply(request(&paths, Request::ForceCapture))?;
    let Reply::Captured { outcome, message } = reply else {
        anyhow::bail!("unexpected reply to a test screenshot");
    };
    if outcome == "uploaded" {
        println!("{}", style::good(&message));
    } else {
        println!("{}", style::warn(&message));
    }
    Ok(())
}

/// On a terminal the countdown rewrites one line; piped, each second gets its own.
fn count_down_to_screenshot() {
    let terminal = io::stdout().is_terminal();
    for left in (1..=TEST_SCREENSHOT_DELAY_SECS).rev() {
        let unit = if left == 1 { "second" } else { "seconds" };
        let line = format!("Taking screenshot in {left} {unit}...");
        if terminal {
            // Trailing spaces cover the longer line this one replaces.
            print!("\r{line}  ");
            let _ = io::stdout().flush();
        } else {
            println!("{line}");
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    if terminal {
        println!();
    }
}

fn prompt_yes_no(prompt: &str, default_yes: bool) -> Result<bool> {
    let suffix = if default_yes { "[Y/n]" } else { "[y/N]" };

    loop {
        print!("{} {suffix} ", style::heading(prompt));
        io::stdout().flush().context("failed flushing stdout")?;

        let mut value = String::new();
        io::stdin()
            .read_line(&mut value)
            .context("failed reading stdin")?;

        let normalized = value.trim().to_ascii_lowercase();
        if normalized.is_empty() {
            return Ok(default_yes);
        }
        if matches!(normalized.as_str(), "y" | "yes") {
            return Ok(true);
        }
        if matches!(normalized.as_str(), "n" | "no") {
            return Ok(false);
        }

        println!("Please answer y or n.");
    }
}

fn parse_risk(raw: &str) -> std::result::Result<f32, String> {
    let risk = raw
        .parse::<f32>()
        .map_err(|_| "risk must be a number between 0 and 1".to_string())?;
    if !risk.is_finite() || !(0.0..=1.0).contains(&risk) {
        return Err("risk must be a number between 0 and 1".to_string());
    }
    Ok(risk)
}

fn format_risk(risk: f32) -> String {
    let mut value = format!("{risk:.3}");
    while value.contains('.') && value.ends_with('0') {
        value.pop();
    }
    if value.ends_with('.') {
        value.pop();
    }
    value
}

#[cfg(test)]
mod tests {
    use super::{
        Cli, Commands, DaemonCommands, Tone, journal_args, parse_os_release, screenshot_reply,
        status_headline, stop_refusal, web_app_link,
    };
    use clap::Parser;
    use virtue_core::{ErrorCode, Reply, ServiceStatus, StatusHeadline};

    // CLIENT-008: a failed test screenshot shows the core's message after
    // "Test screenshot failed".
    #[test]
    fn a_failed_test_screenshot_names_the_error() {
        let reply = Reply::error(ErrorCode::CannotReachServer, "Can't reach Virtue.");
        let text = format!("{:#}", screenshot_reply(reply).unwrap_err());
        assert_eq!(text, "Test screenshot failed: Can't reach Virtue.");
    }

    // CLIENT-011: `virtue daemon stop` records no stop while signed out or
    // already paused, and says why.
    #[test]
    fn daemon_stop_refuses_when_signed_out_or_paused() {
        let signed_out = ServiceStatus {
            is_running: true,
            ..Default::default()
        };
        assert_eq!(
            stop_refusal(&signed_out),
            Some("Not signed in, so there is no monitoring to pause.")
        );

        let paused = ServiceStatus {
            is_authenticated: true,
            monitoring_stopped: true,
            ..signed_out.clone()
        };
        assert_eq!(stop_refusal(&paused), Some("Monitoring is already paused."));

        let active = ServiceStatus {
            monitoring_stopped: false,
            ..paused
        };
        assert_eq!(stop_refusal(&active), None);
    }

    // CLIENT-006: each core headline reads as its words, with the fixing
    // command for signed out and paused.
    #[test]
    fn status_headline_maps_the_core_headline() {
        use StatusHeadline::*;
        let login: &[&str] = &["virtue login"];
        let start: &[&str] = &["virtue daemon start"];
        let cases = [
            (SignedOut, "Signed out", Tone::Bad, login),
            (Paused, "Monitoring paused", Tone::Bad, start),
            (NeedsAttention, "Monitoring needs attention", Tone::Bad, &[]),
            (Active, "Monitoring active", Tone::Good, &[]),
            (Waiting, "Waiting for the first screenshot", Tone::Warn, &[]),
        ];
        for (row, text, tone, fix_commands) in cases {
            let headline = status_headline(&ServiceStatus {
                is_running: true,
                headline: row,
                ..Default::default()
            });
            assert_eq!(headline.text, text);
            assert_eq!(headline.tone, tone);
            assert_eq!(headline.fix_commands, fix_commands);
            let purpose = if row == Paused {
                "resume monitoring"
            } else {
                "fix this"
            };
            assert_eq!(headline.fix_purpose, purpose);
        }
    }

    // CLIENT-006: with the daemon not running, "Monitoring stopped" comes
    // after signed out and paused and before the rest.
    #[test]
    fn status_headline_puts_stopped_after_signed_out_and_paused() {
        let stopped = |row| {
            status_headline(&ServiceStatus {
                is_running: false,
                headline: row,
                ..Default::default()
            })
        };
        // Login needs the daemon, so a signed-out user with it stopped starts it first.
        let signed_out = stopped(StatusHeadline::SignedOut);
        assert_eq!(signed_out.text, "Signed out");
        assert_eq!(
            signed_out.fix_commands,
            ["virtue daemon start", "virtue login"]
        );
        assert_eq!(stopped(StatusHeadline::Paused).text, "Monitoring paused");
        for row in [
            StatusHeadline::NeedsAttention,
            StatusHeadline::Active,
            StatusHeadline::Waiting,
        ] {
            let headline = stopped(row);
            assert_eq!(headline.text, "Monitoring stopped");
            assert_eq!(headline.fix_commands, ["virtue daemon start"]);
        }
    }

    // CLIENT-007: ages read Ns, Nm, Nh Mm or Nd Nh ago, rounded down, without
    // a second unit of zero.
    #[test]
    fn formats_relative_ages() {
        const S: i64 = 1000;
        const M: i64 = 60 * S;
        const H: i64 = 60 * M;
        const D: i64 = 24 * H;
        let cases = [
            (-1, "in the future"),
            (0, "0s ago"),
            (59 * S + 999, "59s ago"),
            (M, "1m ago"),
            (59 * M + 59 * S, "59m ago"),
            (H, "1h ago"),
            (4 * H + 54 * M, "4h 54m ago"),
            (23 * H + 59 * M + 59 * S, "23h 59m ago"),
            (D, "1d ago"),
            (2 * D + 3 * H + 30 * M, "2d 3h ago"),
            (40 * D + 10 * H, "40d 10h ago"),
        ];
        for (delta_ms, expected) in cases {
            assert_eq!(super::format_age(delta_ms), expected, "{delta_ms} ms");
        }
    }

    // CLIENT-020: `virtue report-issue` parses with no flags.
    #[test]
    fn cli_accepts_report_issue_command() {
        let cli = Cli::try_parse_from(["virtue", "report-issue"])
            .expect("report-issue command should parse");
        assert!(matches!(
            cli.command,
            Commands::ReportIssue {
                message: None,
                contact_email: None,
                yes: false,
            }
        ));
    }

    // CLIENT-020: `virtue report-issue` parses --message, --contact-email and --yes.
    #[test]
    fn cli_accepts_report_issue_flags() {
        let cli = Cli::try_parse_from([
            "virtue",
            "report-issue",
            "--message",
            "Screenshots stopped uploading",
            "--contact-email",
            "me@example.com",
            "--yes",
        ])
        .expect("report-issue flags should parse");
        assert!(matches!(
            cli.command,
            Commands::ReportIssue { message: Some(m), contact_email: Some(e), yes: true }
                if m == "Screenshots stopped uploading" && e == "me@example.com"
        ));
    }

    // CLIENT-016: platform details read NAME and VERSION from os-release, quotes stripped.
    #[test]
    fn parse_os_release_reads_name_and_version() {
        let contents = "NAME=\"Ubuntu\"\nVERSION=\"24.04.1 LTS (Noble Numbat)\"\nID=ubuntu\n";
        assert_eq!(
            parse_os_release(contents),
            (
                Some("Ubuntu".to_string()),
                Some("24.04.1 LTS (Noble Numbat)".to_string())
            )
        );
    }

    // CLIENT-016: missing NAME and VERSION read as absent.
    #[test]
    fn parse_os_release_handles_missing_fields() {
        assert_eq!(parse_os_release("ID=arch\n"), (None, None));
    }

    // CLIENT-020: `virtue login` parses with no flags.
    #[test]
    fn cli_accepts_login_command() {
        let cli = Cli::try_parse_from(["virtue", "login"]).expect("login command should parse");
        assert!(matches!(
            cli.command,
            Commands::Login {
                create_account: false,
                no_browser: false,
                device_name: None,
                server: None,
            }
        ));
    }

    // CLIENT-034: `virtue login` parses --server.
    #[test]
    fn cli_accepts_login_server_flag() {
        let cli = Cli::try_parse_from(["virtue", "login", "--server", "virtue.example.org"])
            .expect("login --server should parse");
        assert!(matches!(
            cli.command,
            Commands::Login {
                server: Some(server),
                ..
            } if server == "virtue.example.org"
        ));
    }

    // CLIENT-034: an empty --server fails before any prompt or request,
    // rather than signing in to the default server.
    #[test]
    fn login_with_an_empty_server_address_fails() {
        let dir =
            std::env::temp_dir().join(format!("virtue-linux-empty-server-{}", std::process::id()));
        let paths = crate::config::ClientPaths {
            config_dir: dir.clone(),
            data_dir: dir.clone(),
            state_dir: dir,
        };
        let err =
            super::login(paths, false, true, Some("box".into()), Some("   ".into())).unwrap_err();
        assert_eq!(err.to_string(), "Server address is required");
    }

    // CLIENT-034: web app links use the server's own web app when it named one.
    #[test]
    fn web_app_links_follow_the_servers_web_app() {
        let mut status = ServiceStatus {
            is_authenticated: true,
            ..Default::default()
        };
        assert_eq!(
            web_app_link(&status, "/partners"),
            "https://app.virtueinitiative.org/partners"
        );
        status.web_app_url = Some("https://virtue.example.org".into());
        assert_eq!(
            web_app_link(&status, "/partners"),
            "https://virtue.example.org/partners"
        );
    }

    // CLIENT-020: `virtue login` parses --device-name.
    #[test]
    fn cli_accepts_login_device_name_flag() {
        let cli = Cli::try_parse_from(["virtue", "login", "--device-name", "My Box"])
            .expect("login --device-name should parse");
        assert!(matches!(
            cli.command,
            Commands::Login {
                device_name: Some(name),
                server: None,
                ..
            } if name == "My Box"
        ));
    }

    // CLIENT-004: `virtue login` parses --create-account and --no-browser.
    #[test]
    fn cli_accepts_login_browser_flags() {
        let cli =
            Cli::try_parse_from(["virtue", "login", "--create-account", "--no-browser"]).unwrap();
        assert!(matches!(
            cli.command,
            Commands::Login {
                create_account: true,
                no_browser: true,
                ..
            }
        ));
    }

    fn error(code: &str) -> Reply {
        Reply::Error(virtue_core::ErrorReply {
            code: code.into(),
            message: format!("{code}."),
            details: None,
        })
    }

    /// Waits on a link that expires at 10 and gets `replies` in order, one
    /// each time `pause` counts up. Returns the result and how many were asked for.
    fn wait_on(replies: Vec<Reply>) -> (Result<String, String>, i64) {
        let mut replies = replies.into_iter();
        let mut now = 0;
        let result = super::wait_for_approval(
            10,
            |_| {
                now += 1;
                Ok(now)
            },
            || replies.next().expect("asked again after the last reply"),
            |_| panic!("must not get stuck"),
        );
        (result.map_err(|err| err.to_string()), now)
    }

    // CORE-036: login keeps asking while the link is pending or the server is
    // out of reach, and stops at any other reply.
    #[test]
    fn login_waits_until_the_link_is_approved() {
        let approved = || Reply::LoggedIn {
            device_id: "dev_0123".into(),
        };
        let (result, asked) = wait_on(vec![
            error("link_pending"),
            error("cannot_reach_server"),
            error("link_pending"),
            approved(),
        ]);
        assert_eq!((result.as_deref(), asked), (Ok("dev_0123"), 4));

        let (result, asked) = wait_on(vec![error("link_pending"), error("link_expired")]);
        assert_eq!((result, asked), (Err("link_expired.".into()), 2));
    }

    // CORE-036, CLIENT-004: a server that stays out of reach is given up on
    // when the code expires.
    #[test]
    fn login_stops_at_the_links_end_when_the_server_is_out_of_reach() {
        let (result, asked) = wait_on((0..20).map(|_| error("cannot_reach_server")).collect());
        assert_eq!(
            (result, asked),
            (Err("The sign-in code expired. Start again.".into()), 10)
        );
    }

    // CORE-036: other errors are asked through for two minutes. Then login says
    // so and waits for the user, until an answer that is not an error (CLIENT-004).
    #[test]
    fn login_waits_for_the_user_after_two_minutes_of_errors() {
        let mut replies = vec![
            error("internal_error"),
            error("internal_error"),
            error("internal_error"),
            error("internal_error"),
            error("link_pending"),
            Reply::LoggedIn {
                device_id: "dev_0123".into(),
            },
        ]
        .into_iter();
        let (mut now, mut pauses, mut messages) = (0, Vec::new(), Vec::new());
        let result = super::wait_for_approval(
            i64::MAX,
            |paused| {
                pauses.push(paused);
                now += 60_000;
                Ok(now)
            },
            || replies.next().unwrap(),
            |message| {
                messages.push(message.to_owned());
                Ok(())
            },
        );
        assert_eq!(result.unwrap(), "dev_0123");
        assert_eq!(pauses, [false, false, false, true, true, false]);
        assert_eq!(messages, ["internal_error.", "internal_error."]);
    }

    // CLIENT-004: giving up stops the wait without another question.
    #[test]
    fn login_stops_when_the_user_gives_up() {
        let result = super::wait_for_approval(
            10,
            |_| Err(anyhow::anyhow!("Login cancelled.")),
            || panic!("must not ask"),
            |_| panic!("must not get stuck"),
        );
        assert_eq!(result.unwrap_err().to_string(), "Login cancelled.");
    }

    // CLIENT-040: the reminder names the address and the web app, only while
    // the signed-in account's email is not confirmed.
    #[test]
    fn an_unconfirmed_email_is_reminded_of() {
        let mut status = ServiceStatus {
            is_authenticated: true,
            account_email: Some("ada@example.org".into()),
            email_unconfirmed: Some(true),
            ..Default::default()
        };
        let reminder = super::confirm_email_reminder(&status).unwrap();
        assert!(reminder.contains("Confirm your email."), "{reminder}");
        assert!(
            reminder.contains("Open the link we sent to ada@example.org."),
            "{reminder}"
        );
        assert!(
            reminder.contains("https://app.virtueinitiative.org/settings"),
            "{reminder}"
        );
        status.email_unconfirmed = None;
        assert_eq!(super::confirm_email_reminder(&status), None);
    }

    // CLIENT-020: `virtue logout` parses.
    #[test]
    fn cli_accepts_logout_command() {
        let cli = Cli::try_parse_from(["virtue", "logout"]).expect("logout command should parse");
        assert!(matches!(cli.command, Commands::Logout { yes: false }));
    }

    // CLIENT-020: `virtue status` parses.
    #[test]
    fn cli_accepts_status_command() {
        let cli = Cli::try_parse_from(["virtue", "status"]).expect("status command should parse");
        assert!(matches!(
            cli.command,
            Commands::Status {
                full: false,
                advanced: false,
                json: false,
            }
        ));
    }

    // CLIENT-020: `virtue status --full --advanced` parses.
    #[test]
    fn cli_accepts_status_detail_flags() {
        let cli = Cli::try_parse_from(["virtue", "status", "--full", "--advanced"])
            .expect("status --full --advanced should parse");
        assert!(matches!(
            cli.command,
            Commands::Status {
                full: true,
                advanced: true,
                json: false,
            }
        ));
    }

    // CLIENT-020: `virtue status --json` parses.
    #[test]
    fn cli_accepts_status_json_flag() {
        let cli = Cli::try_parse_from(["virtue", "status", "--json"])
            .expect("status --json should parse");
        assert!(matches!(cli.command, Commands::Status { json: true, .. }));
    }

    // CLIENT-020: bare `virtue daemon` parses as the daemon run.
    #[test]
    fn cli_accepts_bare_daemon_command() {
        let cli = Cli::try_parse_from(["virtue", "daemon"]).expect("daemon command should parse");

        match cli.command {
            Commands::Daemon { command } => assert!(command.is_none()),
            other => panic!("expected daemon command, got {other:?}"),
        }
    }

    // CLIENT-020: `virtue daemon start` parses.
    #[test]
    fn cli_accepts_daemon_start_subcommand() {
        let cli =
            Cli::try_parse_from(["virtue", "daemon", "start"]).expect("daemon start should parse");

        match cli.command {
            Commands::Daemon { command } => {
                assert!(matches!(command, Some(DaemonCommands::Start)));
            }
            other => panic!("expected daemon command, got {other:?}"),
        }
    }

    // CLIENT-020: `virtue daemon stop` parses.
    #[test]
    fn cli_accepts_daemon_stop_subcommand() {
        let cli =
            Cli::try_parse_from(["virtue", "daemon", "stop"]).expect("daemon stop should parse");

        match cli.command {
            Commands::Daemon { command } => {
                assert!(matches!(command, Some(DaemonCommands::Stop { yes: false })));
            }
            other => panic!("expected daemon command, got {other:?}"),
        }
    }

    // CLIENT-020: `virtue daemon stop --yes` parses.
    #[test]
    fn cli_accepts_daemon_stop_yes_flag() {
        let cli = Cli::try_parse_from(["virtue", "daemon", "stop", "--yes"])
            .expect("daemon stop --yes should parse");

        match cli.command {
            Commands::Daemon { command } => {
                assert!(matches!(command, Some(DaemonCommands::Stop { yes: true })));
            }
            other => panic!("expected daemon command, got {other:?}"),
        }
    }

    // CLIENT-016: Linux attaches the last two days of the service journal.
    #[test]
    fn journal_query_reaches_back_two_days() {
        let args = journal_args("virtue.service");
        let since = args
            .iter()
            .position(|a| a == "--since")
            .expect("--since is passed");
        assert_eq!(args[since + 1], "-2 days");
        assert!(args.contains(&"virtue.service".to_string()));
    }
}
