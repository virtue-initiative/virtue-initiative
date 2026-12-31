using Virtue.WindowsApp.Core;
using Xunit;

namespace Virtue.WindowsApp.Tests;

// The exact wording of the text the Windows app shows, from text/strings/en.json (docs/text.md).
public sealed class VTextTests
{
    // CLIENT-004: the wording this section covers.
    [Fact]
    public void CLIENT_004_wording()
    {
        Assert.Equal(
            "Signing out...",
            VText.T("windows.signing_out"));
        Assert.Equal(
            "Password is required.",
            VText.T("windows.password_required"));
        Assert.Equal(
            "Email is required.",
            VText.T("windows.email_required"));
    }

    // CLIENT-006: the wording this section covers.
    [Fact]
    public void CLIENT_006_wording()
    {
        Assert.Equal(
            "Everything is working. Screenshots are being taken and uploaded.",
            VText.T("windows.details_active"));
        Assert.Equal(
            "Waiting for the first screenshot.",
            VText.T("windows.details_waiting"));
        Assert.Equal(
            "Virtue: waiting for the first screenshot",
            VText.T("windows.tray_waiting"));
        Assert.Equal(
            "Virtue: monitoring active",
            VText.T("windows.tray_active"));
        Assert.Equal(
            "Virtue: monitoring needs attention",
            VText.T("windows.tray_needs_attention"));
        Assert.Equal(
            "Virtue: monitoring paused",
            VText.T("windows.tray_paused"));
        Assert.Equal(
            "Virtue: {error}",
            VText.T("windows.tray_error"));
        Assert.Equal(
            "Virtue: monitoring stopped",
            VText.T("windows.tray_stopped"));
        Assert.Equal(
            "Virtue: sign in required",
            VText.T("windows.tray_sign_in_required"));
        Assert.Equal(
            "Virtue: loading status",
            VText.T("windows.tray_loading"));
        Assert.Equal(
            " (update ready)",
            VText.T("windows.tray_update_ready"));
        Assert.Equal(
            "Virtue is getting ready. The first screenshot is taken within a few minutes.",
            VText.T("windows.sentence_getting_ready"));
        Assert.Equal(
            "Virtue is capturing every screen. Last screenshot at {time}.",
            VText.T("windows.sentence_active"));
        Assert.Equal(
            "Recent screenshot captures failed.",
            VText.T("windows.sentence_captures_failed"));
        Assert.Equal(
            "Monitoring is paused on this device.",
            VText.T("windows.sentence_paused"));
        Assert.Equal(
            "Monitoring has been paused on this device since {time}.",
            VText.T("windows.sentence_paused_since"));
        Assert.Equal(
            "Monitoring is stopped on this device.",
            VText.T("windows.sentence_stopped"));
        Assert.Equal(
            "Checking your sign-in status...",
            VText.T("windows.checking_sign_in"));
        Assert.Equal(
            "Waiting for the first screenshot",
            VText.T("windows.headline_waiting"));
        Assert.Equal(
            "Monitoring active",
            VText.T("windows.headline_active"));
        Assert.Equal(
            "Monitoring needs attention",
            VText.T("windows.headline_needs_attention"));
        Assert.Equal(
            "Monitoring stopped",
            VText.T("windows.headline_stopped"));
        Assert.Equal(
            "Monitoring paused",
            VText.T("windows.headline_paused"));
        Assert.Equal(
            "Signed out",
            VText.T("windows.headline_signed_out"));
    }

    // CLIENT-007: the wording this section covers.
    [Fact]
    public void CLIENT_007_wording()
    {
        Assert.Equal(
            "Not applicable",
            VText.T("windows.status_not_applicable"));
        Assert.Equal(
            "Needs attention",
            VText.T("windows.status_needs_attention"));
        Assert.Equal(
            "Waiting",
            VText.T("windows.status_waiting"));
        Assert.Equal(
            "Working",
            VText.T("windows.status_working"));
        Assert.Equal(
            "Logs",
            VText.T("windows.logs"));
        Assert.Equal(
            "{build_label} | Windows package {package}",
            VText.T("windows.build_with_package"));
        Assert.Equal(
            "Build",
            VText.T("windows.build_row"));
        Assert.Equal(
            "Recent errors",
            VText.T("windows.recent_errors"));
        Assert.Equal(
            "Last skip reason",
            VText.T("windows.last_skip_reason"));
        Assert.Equal(
            "Last screenshot",
            VText.T("windows.last_screenshot"));
        Assert.Equal(
            "Last attempt",
            VText.T("windows.last_attempt"));
        Assert.Equal(
            "Last loop",
            VText.T("windows.last_loop"));
        Assert.Equal(
            "Monitor state",
            VText.T("windows.monitor_state"));
        Assert.Equal(
            "Pending requests",
            VText.T("windows.pending_requests"));
        Assert.Equal(
            "Waiting in batch",
            VText.T("windows.waiting_in_batch"));
        Assert.Equal(
            "Last upload",
            VText.T("windows.last_upload"));
        Assert.Equal(
            "Batch window",
            VText.T("windows.batch_window"));
        Assert.Equal(
            "Capture interval",
            VText.T("windows.capture_interval"));
        Assert.Equal(
            "API URL",
            VText.T("windows.api_url"));
        Assert.Equal(
            "Device ID",
            VText.T("windows.device_id"));
        Assert.Equal(
            "Device name",
            VText.T("windows.device_name"));
        Assert.Equal(
            "None",
            VText.T("windows.none"));
        Assert.Equal(
            "Recent problems",
            VText.T("windows.recent_problems"));
        Assert.Equal(
            "Unknown",
            VText.T("windows.unknown"));
        Assert.Equal(
            "Last problem",
            VText.T("windows.last_problem"));
        Assert.Equal(
            "Monitoring could not start",
            VText.T("windows.could_not_start"));
        Assert.Equal(
            "Loading...",
            VText.T("windows.loading"));
        Assert.Equal(
            "No",
            VText.T("windows.no"));
        Assert.Equal(
            "Signed in",
            VText.T("windows.signed_in"));
        Assert.Equal(
            "Partners",
            VText.T("windows.partners"));
        Assert.Equal(
            "Add a partner on the Virtue website so someone receives your reports.",
            VText.T("windows.add_partner_hint"));
        Assert.Equal(
            "Yes",
            VText.T("windows.yes"));
        Assert.Equal(
            "Waiting to upload",
            VText.T("windows.waiting_to_upload"));
        Assert.Equal(
            "The first one is taken within a few minutes.",
            VText.T("windows.first_screenshot_hint"));
        Assert.Equal(
            "None yet",
            VText.T("windows.none_yet"));
        Assert.Equal(
            "Not signed in",
            VText.T("windows.not_signed_in"));
        Assert.Equal(
            "Build {build_label} | Windows package {package}",
            VText.T("windows.build_with_windows_package"));
        Assert.Equal(
            "Build {build_label}",
            VText.T("windows.build"));
    }

    // CLIENT-008: the wording this section covers.
    [Fact]
    public void CLIENT_008_wording()
    {
        Assert.Equal(
            "Test screenshot failed: {error}",
            VText.T("windows.test_failed"));
        Assert.Equal(
            "Screenshot uploading...",
            VText.T("windows.screenshot_uploading"));
        Assert.Equal(
            "Taking screenshot in 1 second...",
            VText.T("windows.test_screenshot_waiting", ("count", 1)));
        Assert.Equal(
            "Taking screenshot in 2 seconds...",
            VText.T("windows.test_screenshot_waiting", ("count", 2)));
    }

    // CLIENT-011: the wording this section covers.
    [Fact]
    public void CLIENT_011_wording()
    {
        Assert.Equal(
            "Resuming monitoring...",
            VText.T("windows.resuming"));
    }

    // CLIENT-015: the wording this section covers.
    [Fact]
    public void CLIENT_015_wording()
    {
        Assert.Equal(
            "Something went wrong in Virtue. Try again, and report an issue if it keeps happening.",
            VText.T("windows.something_went_wrong"));
    }

    // CLIENT-027: the wording this section covers.
    [Fact]
    public void CLIENT_027_wording()
    {
        Assert.Equal(
            "Close",
            VText.T("windows.close"));
        Assert.Equal(
            "Cancel",
            VText.T("windows.cancel"));
        Assert.Equal(
            "Sign out",
            VText.T("windows.sign_out"));
        Assert.Equal(
            "Anyone monitoring you may be alerted, and alerted again when you sign back in.",
            VText.T("windows.may_be_alerted_again"));
        Assert.Equal(
            "Signing out will deactivate this device and stop monitoring. Signing back in restores this device.",
            VText.T("windows.sign_out_confirm_message"));
        Assert.Equal(
            "Sign out of Virtue?",
            VText.T("windows.sign_out_confirm_title"));
        Assert.Equal(
            "Exit anyway",
            VText.T("windows.exit_anyway"));
        Assert.Equal(
            "Exiting now records no stop.",
            VText.T("windows.exit_records_no_stop"));
        Assert.Equal(
            "Monitoring is not running, so nothing is being monitored. {error}",
            VText.T("windows.not_running"));
        Assert.Equal(
            "Could not stop monitoring",
            VText.T("windows.could_not_stop"));
        Assert.Equal(
            "Stop monitoring",
            VText.T("windows.stop_monitoring"));
        Assert.Equal(
            "People monitoring you may be alerted.",
            VText.T("windows.may_be_alerted"));
        Assert.Equal(
            "This will stop monitoring on this device and close the main window and tray app.",
            VText.T("windows.exit_confirm_message"));
        Assert.Equal(
            "Stop monitoring and close Virtue?",
            VText.T("windows.exit_confirm_title"));
        Assert.Equal(
            "Send anyway",
            VText.T("windows.send_anyway"));
        Assert.Equal(
            "Add email",
            VText.T("windows.add_email"));
        Assert.Equal(
            "We can't reply to you without your email address.",
            VText.T("windows.cannot_reply"));
        Assert.Equal(
            "Thanks, your report was sent to the Virtue Initiative team.",
            VText.T("windows.report_sent_thanks"));
        Assert.Equal(
            "Report sent",
            VText.T("windows.report_sent"));
        Assert.Equal(
            "Please describe the issue.",
            VText.T("windows.describe_issue_error"));
        Assert.Equal(
            "Test screenshot",
            VText.T("windows.test_screenshot"));
        Assert.Equal(
            "Screenshot uploaded",
            VText.T("windows.screenshot_uploaded"));
        Assert.Equal(
            "Sending report...",
            VText.T("windows.sending_report"));
        Assert.Equal(
            "Signing in...",
            VText.T("windows.signing_in"));
        Assert.Equal(
            "Send report",
            VText.T("windows.send_report"));
        Assert.Equal(
            "Sending...",
            VText.T("windows.sending"));
        Assert.Equal(
            "Sign in",
            VText.T("windows.sign_in_button"));
        Assert.Equal(
            "Add more partners",
            VText.T("windows.add_more_partners"));
        Assert.Equal(
            "Add partners",
            VText.T("windows.add_partners"));
        Assert.Equal(
            "Manage partners",
            VText.T("windows.manage_partners"));
        Assert.Equal(
            "An update is ready and will install soon.",
            VText.T("windows.update_ready_soon"));
        Assert.Equal(
            "Virtue will restart to update in {countdown}.",
            VText.T("windows.restart_in"));
        Assert.Equal(
            "Installing the update. Virtue will close and restart itself within a minute.",
            VText.T("windows.installing_update"));
        Assert.Equal(
            "Licenses",
            VText.T("windows.licenses"));
        Assert.Equal(
            "Report an issue",
            VText.T("windows.report_an_issue"));
        Assert.Equal(
            "What Virtue monitors",
            VText.T("windows.what_virtue_monitors"));
        Assert.Equal(
            "Status details",
            VText.T("windows.status_details"));
        Assert.Equal(
            "Advanced",
            VText.T("windows.advanced"));
        Assert.Equal(
            "Problems",
            VText.T("windows.problems"));
        Assert.Equal(
            "Account",
            VText.T("windows.account"));
        Assert.Equal(
            "Screenshots",
            VText.T("windows.screenshots"));
        Assert.Equal(
            "Includes timestamps, monitoring status, and error messages from the last two days. No screenshots or window titles are included. Known tokens are redacted automatically.",
            VText.T("windows.report_logs_note"));
        Assert.Equal(
            "Include the last two days of diagnostic logs",
            VText.T("windows.include_logs"));
        Assert.Equal(
            "Contact email (optional)",
            VText.T("windows.contact_email_optional"));
        Assert.Equal(
            "Describe the issue",
            VText.T("windows.describe_issue"));
        Assert.Equal(
            "Learn more",
            VText.T("windows.learn_more"));
        Assert.Equal(
            "Check for updates",
            VText.T("windows.check_for_updates"));
        Assert.Equal(
            "Show password",
            VText.T("windows.show_password"));
        Assert.Equal(
            "Hide password",
            VText.T("windows.hide_password"));
        Assert.Equal(
            "Password",
            VText.T("windows.password"));
        Assert.Equal(
            "Don't have an account? Sign up",
            VText.T("windows.sign_up_link"));
        Assert.Equal(
            "Custom server URL",
            VText.T("windows.custom_server_url"));
        Assert.Equal(
            "Device name (default \"{name}\")",
            VText.T("windows.device_name_placeholder"));
        Assert.Equal(
            "Email",
            VText.T("windows.email"));
        Assert.Equal(
            "Sign in to start monitoring on this device.",
            VText.T("windows.sign_in_intro"));
        Assert.Equal(
            "Sign in",
            VText.T("windows.sign_in_heading"));
        Assert.Equal(
            "Menu",
            VText.T("windows.menu"));
        Assert.Equal(
            "Virtue Initiative website",
            VText.T("windows.website_link_name"));
        Assert.Equal(
            "Virtue Initiative",
            VText.T("windows.brand_name"));
        Assert.Equal(
            "Update ready",
            VText.T("windows.update_ready"));
        Assert.Equal(
            "Virtue",
            VText.T("windows.app_name"));
        Assert.Equal(
            "Open log folder",
            VText.T("windows.open_log_folder"));
        Assert.Equal(
            "Resume monitoring",
            VText.T("windows.resume_monitoring"));
        Assert.Equal(
            "Restart now to update",
            VText.T("windows.restart_to_update"));
        Assert.Equal(
            "Back",
            VText.T("windows.back"));
        Assert.Equal(
            "Virtue takes a screenshot of every screen about every 5 minutes. Screenshots are blurred, have text blacked out, and can only be seen by you and your partners.",
            VText.T("windows.monitoring_explainer"));
        Assert.Equal(
            "Virtue: starting",
            VText.T("windows.tray_starting"));
        Assert.Equal(
            "Exit",
            VText.T("windows.tray_exit"));
        Assert.Equal(
            "Open",
            VText.T("windows.tray_open"));
    }

    // CLIENT-029: the wording this section covers.
    [Fact]
    public void CLIENT_029_wording()
    {
        Assert.Equal(
            "Update install did not complete; it will be retried.",
            VText.T("windows.update_install_retry"));
        Assert.Equal(
            "Update downloaded.",
            VText.T("windows.update_downloaded"));
        Assert.Equal(
            "Checking for updates...",
            VText.T("windows.checking_updates"));
        Assert.Equal(
            "Update already downloaded.",
            VText.T("windows.update_already_downloaded"));
        Assert.Equal(
            "Update checks are unavailable.",
            VText.T("windows.update_unavailable"));
        Assert.Equal(
            "No updates found.",
            VText.T("windows.no_updates"));
        Assert.Equal(
            "Update found; downloading...",
            VText.T("windows.update_found"));
        Assert.Equal(
            "Update check failed.",
            VText.T("windows.update_check_failed"));
    }

    // CLIENT-038: the wording this section covers.
    [Fact]
    public void CLIENT_038_wording()
    {
        Assert.Equal(
            "The license notices are missing from this install. Reinstall Virtue to get them back.",
            VText.T("windows.notices_missing"));
    }
}
