import XCTest

@testable import VirtueKit

// The exact wording of the text the Apple apps show, from text/strings/en.json (docs/text.md).
final class VTextTests: XCTestCase {
    // CLIENT-004: the wording this section covers.
    func testCLIENT004Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.sign_up_link"),
            "Don't have an account? Sign up")
        XCTAssertEqual(
            VText.t("apple.mac.log_in_button"),
            "Log In")
        XCTAssertEqual(
            VText.t("apple.mac.logging_in"),
            "Logging In…")
        XCTAssertEqual(
            VText.t("apple.mac.advanced"),
            "Advanced")
        XCTAssertEqual(
            VText.t("apple.mac.custom_server_url"),
            "Custom server URL")
        XCTAssertEqual(
            VText.t("apple.mac.device_name_placeholder"),
            "Device name (default \"{name}\")")
        XCTAssertEqual(
            VText.t("apple.mac.show_password"),
            "Show password")
        XCTAssertEqual(
            VText.t("apple.mac.hide_password"),
            "Hide password")
        XCTAssertEqual(
            VText.t("apple.mac.password"),
            "Password")
        XCTAssertEqual(
            VText.t("apple.mac.email"),
            "Email")
        XCTAssertEqual(
            VText.t("apple.mac.log_in_intro"),
            "Log in to start monitoring on this device.")
        XCTAssertEqual(
            VText.t("apple.mac.log_in_heading"),
            "Log in")
        XCTAssertEqual(
            VText.t("apple.mac.password_required"),
            "Password is required")
        XCTAssertEqual(
            VText.t("apple.mac.email_required"),
            "Email is required")
        XCTAssertEqual(
            VText.t("apple.ios.consent_message"),
            "After you sign in and turn on the Safari extension, Virtue takes a screenshot of the web page you are viewing in Safari about every 5 minutes. Screenshots are blurred, text is blacked out, and they are encrypted before upload. The accountability partners you invite can view them. Your partners may be alerted if you pause monitoring or sign out."
        )
        XCTAssertEqual(
            VText.t("apple.ios.agree_and_sign_in"),
            "Agree and Sign In")
        XCTAssertEqual(
            VText.t("apple.ios.cancel"),
            "Cancel")
        XCTAssertEqual(
            VText.t("apple.ios.consent_title"),
            "Allow Virtue to monitor Safari?")
        XCTAssertEqual(
            VText.t("apple.ios.sign_up_link"),
            "Don't have an account? Sign up")
        XCTAssertEqual(
            VText.t("apple.ios.sign_in_button"),
            "Sign In")
        XCTAssertEqual(
            VText.t("apple.ios.signing_in"),
            "Signing In…")
        XCTAssertEqual(
            VText.t("apple.ios.custom_server_url"),
            "Custom server URL")
        XCTAssertEqual(
            VText.t("apple.ios.device_name_placeholder"),
            "Device name (default \"{name}\")")
        XCTAssertEqual(
            VText.t("apple.ios.show_password"),
            "Show password")
        XCTAssertEqual(
            VText.t("apple.ios.hide_password"),
            "Hide password")
        XCTAssertEqual(
            VText.t("apple.ios.password"),
            "Password")
        XCTAssertEqual(
            VText.t("apple.ios.sign_in_heading"),
            "Sign in")
    }

    // CLIENT-005: the wording this section covers.
    func testCLIENT005Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.sign_out"),
            "Sign Out")
        XCTAssertEqual(
            VText.t("apple.mac.signing_out"),
            "Signing Out…")
        XCTAssertEqual(
            VText.t("apple.mac.sign_out_confirm_message"),
            "Signing out will deactivate this device and stop monitoring. Anyone monitoring you may be alerted. Signing back in restores this device and alerts them again."
        )
        XCTAssertEqual(
            VText.t("apple.mac.cancel"),
            "Cancel")
        XCTAssertEqual(
            VText.t("apple.mac.sign_out_confirm_title"),
            "Sign out?")
        XCTAssertEqual(
            VText.t("apple.mac.stop_confirm_message"),
            "This will stop monitoring on this device and quit Virtue. People monitoring you may be alerted."
        )
        XCTAssertEqual(
            VText.t("apple.mac.stop_confirm_button"),
            "Stop Monitoring and Quit")
        XCTAssertEqual(
            VText.t("apple.mac.stop_confirm_title"),
            "Stop monitoring and quit?")
        XCTAssertEqual(
            VText.t("apple.mac.report_sent_thanks"),
            "Thanks, your report was sent to the Virtue Initiative team.")
        XCTAssertEqual(
            VText.t("apple.mac.ok"),
            "OK")
        XCTAssertEqual(
            VText.t("apple.mac.report_sent"),
            "Report Sent")
        XCTAssertEqual(
            VText.t("apple.ios.sign_out"),
            "Sign Out")
        XCTAssertEqual(
            VText.t("apple.ios.signing_out"),
            "Signing Out…")
        XCTAssertEqual(
            VText.t("apple.ios.sign_out_confirm_message"),
            "Signing out will deactivate this device and stop monitoring. Anyone monitoring you may be alerted. Signing back in restores this device and alerts them again."
        )
        XCTAssertEqual(
            VText.t("apple.ios.sign_out_confirm_title"),
            "Sign out?")
    }

    // CLIENT-006: the wording this section covers.
    func testCLIENT006Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.status_not_applicable"),
            "Not applicable")
        XCTAssertEqual(
            VText.t("apple.mac.status_needs_attention"),
            "Needs attention")
        XCTAssertEqual(
            VText.t("apple.mac.status_not_yet"),
            "Not yet")
        XCTAssertEqual(
            VText.t("apple.mac.status_working"),
            "Working")
        XCTAssertEqual(
            VText.t("apple.mac.learn_more"),
            "Learn more")
        XCTAssertEqual(
            VText.t("apple.mac.monitoring_explainer"),
            "Virtue takes a screenshot of every display about every 5 minutes. Screenshots are blurred, have text blacked out, and can only be seen by you and your partners."
        )
        XCTAssertEqual(
            VText.t("apple.mac.sentence_getting_ready"),
            "Virtue is getting ready. The first screenshot is taken within a few minutes.")
        XCTAssertEqual(
            VText.t("apple.mac.sentence_active"),
            "Virtue is capturing every display.{last}")
        XCTAssertEqual(
            VText.t("apple.mac.sentence_last_screenshot"),
            " Last screenshot at {time}.")
        XCTAssertEqual(
            VText.t("apple.mac.sentence_captures_failed"),
            "Recent screenshot captures failed.")
        XCTAssertEqual(
            VText.t("apple.mac.sentence_paused_since"),
            "Monitoring has been paused on this device since {time}.")
        XCTAssertEqual(
            VText.t("apple.mac.sentence_paused"),
            "Monitoring is paused on this device.")
        XCTAssertEqual(
            VText.t("apple.mac.stop_and_quit_amp"),
            "Stop Monitoring & Quit")
        XCTAssertEqual(
            VText.t("apple.mac.report_an_issue"),
            "Report an Issue")
        XCTAssertEqual(
            VText.t("apple.mac.resume_monitoring"),
            "Resume Monitoring")
        XCTAssertEqual(
            VText.t("apple.mac.relaunch"),
            "Relaunch Virtue")
        XCTAssertEqual(
            VText.t("apple.mac.add_partners"),
            "Add Partners")
        XCTAssertEqual(
            VText.t("apple.mac.add_more_partners"),
            "Add More Partners")
        XCTAssertEqual(
            VText.t("apple.mac.manage_partners"),
            "Manage Partners")
        XCTAssertEqual(
            VText.t("apple.mac.headline_waiting"),
            "Waiting for the first screenshot")
        XCTAssertEqual(
            VText.t("apple.mac.headline_active"),
            "Monitoring active")
        XCTAssertEqual(
            VText.t("apple.mac.headline_needs_attention"),
            "Monitoring needs attention")
        XCTAssertEqual(
            VText.t("apple.mac.headline_paused"),
            "Monitoring paused")
        XCTAssertEqual(
            VText.t("apple.mac.headline_stopped"),
            "Monitoring stopped")
        XCTAssertEqual(
            VText.t("apple.mac.headline_signed_out"),
            "Signed out")
        XCTAssertEqual(
            VText.t("apple.mac.headline_screen_recording_off"),
            "Screen Recording off")
        XCTAssertEqual(
            VText.t("apple.mac.website_label"),
            "Virtue Initiative website")
        XCTAssertEqual(
            VText.t("apple.mac.open_website"),
            "Open virtueinitiative.org")
        XCTAssertEqual(
            VText.t("apple.mac.app_name"),
            "Virtue Initiative")
        XCTAssertEqual(
            VText.t("apple.mac.quit"),
            "Quit")
        XCTAssertEqual(
            VText.t("apple.mac.close_window"),
            "Close Window")
        XCTAssertEqual(
            VText.t("apple.mac.build"),
            "Build {build_label}")
        XCTAssertEqual(
            VText.t("apple.mac.check_for_updates"),
            "Check for Updates")
        XCTAssertEqual(
            VText.t("apple.mac.licenses"),
            "Licenses")
        XCTAssertEqual(
            VText.t("apple.mac.what_virtue_monitors"),
            "What Virtue Monitors")
        XCTAssertEqual(
            VText.t("apple.mac.status_details"),
            "Status Details")
        XCTAssertEqual(
            VText.t("apple.mac.screenshot_uploading"),
            "Screenshot uploading…")
        XCTAssertEqual(
            VText.t("apple.mac.test_screenshot"),
            "Test Screenshot")
        XCTAssertEqual(
            VText.t("apple.mac.back"),
            "Back")
        XCTAssertEqual(
            VText.t("apple.mac.menu"),
            "Menu")
        XCTAssertEqual(
            VText.t("apple.mac.daemon_stopped_unexpectedly"),
            "Virtue background service stopped unexpectedly.\n\nRelaunch the Virtue app to continue monitoring."
        )
        XCTAssertEqual(
            VText.t("apple.mac.daemon_start_failed"),
            "Failed to start background service: {error}")
        XCTAssertEqual(
            VText.t("apple.mac.core_init_failed"),
            "Core initialization failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.state_unknown"),
            "Extension state unknown until Safari sends a heartbeat")
        XCTAssertEqual(
            VText.t("apple.ios.waiting_for_page"),
            "Waiting for a capturable Safari page")
        XCTAssertEqual(
            VText.t("apple.ios.capture_failed"),
            "Safari capture failed")
        XCTAssertEqual(
            VText.t("apple.ios.capture_failed_with"),
            "Safari capture failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.open_safari_to_refresh"),
            "Open Safari to refresh extension state")
        XCTAssertEqual(
            VText.t("apple.ios.capture_unavailable"),
            "Safari extension reachable, but capture is unavailable for the current page")
        XCTAssertEqual(
            VText.t("apple.ios.extension_access_missing"),
            "Safari extension access is missing")
        XCTAssertEqual(
            VText.t("apple.ios.access_missing"),
            "Access missing: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.ready_in_safari"),
            "Ready in Safari")
        XCTAssertEqual(
            VText.t("apple.ios.stopped"),
            "Stopped")
        XCTAssertEqual(
            VText.t("apple.ios.stopped_with_error"),
            "Stopped with error: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.running_in_extension"),
            "Running in Safari extension")
        XCTAssertEqual(
            VText.t("apple.ios.not_started"),
            "Not started yet")
        XCTAssertEqual(
            VText.t("apple.ios.no_heartbeat"),
            "No Safari extension heartbeat yet")
        XCTAssertEqual(
            VText.t("apple.ios.stale"),
            "Stale (open Safari to resume capture)")
        XCTAssertEqual(
            VText.t("apple.ios.active_in_safari"),
            "Active in Safari")
        XCTAssertEqual(
            VText.t("apple.ios.paused"),
            "Paused")
        XCTAssertEqual(
            VText.t("apple.ios.paused_by_user"),
            "Monitoring paused by user")
        XCTAssertEqual(
            VText.t("apple.ios.paused_in_virtue"),
            "Paused in Virtue")
        XCTAssertEqual(
            VText.t("apple.ios.unavailable"),
            "Unavailable")
        XCTAssertEqual(
            VText.t("apple.ios.app_group_unavailable"),
            "App group unavailable")
        XCTAssertEqual(
            VText.t("apple.ios.core_ready"),
            "Core ready")
        XCTAssertEqual(
            VText.t("apple.ios.core_init_failed"),
            "Core initialization failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.directory_setup_failed"),
            "Directory setup failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.monitoring_paused_status"),
            "Monitoring paused. Safari capture will stop on the next extension heartbeat.")
        XCTAssertEqual(
            VText.t("apple.ios.could_not_pause"),
            "Could not pause monitoring. {error}")
        XCTAssertEqual(
            VText.t("apple.ios.pause_failed"),
            "Pause request failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.monitoring_resumed"),
            "Monitoring resumed. Open Safari to restart capture.")
        XCTAssertEqual(
            VText.t("apple.ios.could_not_resume"),
            "Could not resume monitoring. {error}")
        XCTAssertEqual(
            VText.t("apple.ios.resume_failed"),
            "Resume request failed: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.signed_out"),
            "Signed out")
        XCTAssertEqual(
            VText.t("apple.ios.logout_warning"),
            "Logout warning: {error}")
        XCTAssertEqual(
            VText.t("apple.ios.signing_out_status"),
            "Signing out...")
        XCTAssertEqual(
            VText.t("apple.ios.signed_in_enable_extension"),
            "Signed in. Enable Virtue Safari extension in Safari settings.")
        XCTAssertEqual(
            VText.t("apple.ios.signing_in_status"),
            "Signing in...")
        XCTAssertEqual(
            VText.t("apple.ios.password_required"),
            "Password is required")
        XCTAssertEqual(
            VText.t("apple.ios.email_required"),
            "Email is required")
        XCTAssertEqual(
            VText.t("apple.ios.unknown"),
            "Unknown")
        XCTAssertEqual(
            VText.t("apple.ios.not_initialized"),
            "Not initialized")
        XCTAssertEqual(
            VText.t("apple.ios.just_now"),
            "just now")
        XCTAssertEqual(
            VText.t("apple.ios.summary_waiting"),
            "The Safari extension is on. The first screenshot is taken when you next browse in Safari."
        )
        XCTAssertEqual(
            VText.t("apple.ios.summary_active"),
            "The Safari extension is on. Virtue takes screenshots as you browse in Safari.")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_captures_failed"),
            "Recent screenshot captures failed.")
        XCTAssertEqual(
            VText.t("apple.ios.summary_needs_permission"),
            "The Safari extension is missing a permission. Allow it in Settings so Virtue can see every page."
        )
        XCTAssertEqual(
            VText.t("apple.ios.summary_needs_setup"),
            "Virtue is not monitoring yet. Finish the Safari setup steps.")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_paused"),
            "Monitoring is stopped on this device until you resume it.")
        XCTAssertEqual(
            VText.t("apple.ios.sign_in_intro"),
            "Sign in to register this device and start monitoring.")
        XCTAssertEqual(
            VText.t("apple.ios.headline_waiting"),
            "Waiting for the first screenshot")
        XCTAssertEqual(
            VText.t("apple.ios.headline_active"),
            "Monitoring active")
        XCTAssertEqual(
            VText.t("apple.ios.headline_needs_attention"),
            "Monitoring needs attention")
        XCTAssertEqual(
            VText.t("apple.ios.headline_paused"),
            "Monitoring paused")
        XCTAssertEqual(
            VText.t("apple.ios.headline_signed_out"),
            "Signed out")
        XCTAssertEqual(
            VText.t("apple.ios.status_not_applicable"),
            "Not applicable")
        XCTAssertEqual(
            VText.t("apple.ios.status_needs_attention"),
            "Needs attention")
        XCTAssertEqual(
            VText.t("apple.ios.status_not_yet"),
            "Not yet")
        XCTAssertEqual(
            VText.t("apple.ios.status_working"),
            "Working")
        XCTAssertEqual(
            VText.t("apple.ios.licenses"),
            "Licenses")
        XCTAssertEqual(
            VText.t("apple.ios.what_virtue_monitors"),
            "What Virtue Monitors")
        XCTAssertEqual(
            VText.t("apple.ios.learn_more"),
            "Learn more")
        XCTAssertEqual(
            VText.t("apple.ios.monitoring_explainer"),
            "Virtue only captures Safari. It takes a screenshot of the web page you are viewing about every 5 minutes, blurred and with text blacked out."
        )
        XCTAssertEqual(
            VText.t("apple.ios.menu"),
            "Menu")
        XCTAssertEqual(
            VText.t("apple.ios.build"),
            "Build {build_label}")
        XCTAssertEqual(
            VText.t("apple.ios.delete_account"),
            "Delete Account")
        XCTAssertEqual(
            VText.t("apple.ios.terms_of_use"),
            "Terms of Use")
        XCTAssertEqual(
            VText.t("apple.ios.privacy_policy"),
            "Privacy Policy")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_if_used_since"),
            " If you have used Safari since then, tap Check Extension.")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_last_reported"),
            " Safari last reported {time}.")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_watching"),
            "Virtue is watching Safari.")
        XCTAssertEqual(
            VText.t("apple.ios.sentence_getting_ready"),
            "Virtue is getting ready. The first screenshot is taken when you next browse in Safari."
        )
        XCTAssertEqual(
            VText.t("apple.ios.pause_monitoring"),
            "Pause Monitoring")
        XCTAssertEqual(
            VText.t("apple.ios.resume_monitoring"),
            "Resume Monitoring")
        XCTAssertEqual(
            VText.t("apple.ios.add_partners"),
            "Add Partners")
        XCTAssertEqual(
            VText.t("apple.ios.add_more_partners"),
            "Add More Partners")
        XCTAssertEqual(
            VText.t("apple.ios.manage_partners"),
            "Manage Partners")
        XCTAssertEqual(
            VText.t("apple.ios.app_name"),
            "Virtue Initiative")
        XCTAssertEqual(
            VText.t("apple.ios.home"),
            "Home")
    }

    // CLIENT-007: the wording this section covers.
    func testCLIENT007Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.unreachable"),
            "Unreachable (busy)")
        XCTAssertEqual(
            VText.t("apple.mac.stopped"),
            "Stopped")
        XCTAssertEqual(
            VText.t("apple.mac.running"),
            "Running")
        XCTAssertEqual(
            VText.t("apple.mac.logs"),
            "Logs")
        XCTAssertEqual(
            VText.t("apple.mac.service_message"),
            "Service message")
        XCTAssertEqual(
            VText.t("apple.mac.recent_errors"),
            "Recent errors")
        XCTAssertEqual(
            VText.t("apple.mac.last_skip_reason"),
            "Last skip reason")
        XCTAssertEqual(
            VText.t("apple.mac.last_screenshot"),
            "Last screenshot")
        XCTAssertEqual(
            VText.t("apple.mac.last_attempt"),
            "Last attempt")
        XCTAssertEqual(
            VText.t("apple.mac.last_loop"),
            "Last loop")
        XCTAssertEqual(
            VText.t("apple.mac.pending_requests"),
            "Pending requests")
        XCTAssertEqual(
            VText.t("apple.mac.waiting_in_batch"),
            "Waiting in batch")
        XCTAssertEqual(
            VText.t("apple.mac.background_service_state"),
            "Background service state")
        XCTAssertEqual(
            VText.t("apple.mac.build_row"),
            "Build")
        XCTAssertEqual(
            VText.t("apple.mac.batch_window"),
            "Batch window")
        XCTAssertEqual(
            VText.t("apple.mac.capture_interval"),
            "Capture interval")
        XCTAssertEqual(
            VText.t("apple.mac.api_url"),
            "API URL")
        XCTAssertEqual(
            VText.t("apple.mac.device_id"),
            "Device ID")
        XCTAssertEqual(
            VText.t("apple.mac.last_upload"),
            "Last upload")
        XCTAssertEqual(
            VText.t("apple.mac.opens_at_login"),
            "Opens at login")
        XCTAssertEqual(
            VText.t("apple.mac.device_name"),
            "Device name")
        XCTAssertEqual(
            VText.t("apple.mac.reveal_logs"),
            "Reveal Logs")
        XCTAssertEqual(
            VText.t("apple.mac.none"),
            "None")
        XCTAssertEqual(
            VText.t("apple.mac.recent_problems"),
            "Recent problems")
        XCTAssertEqual(
            VText.t("apple.mac.unknown"),
            "Unknown")
        XCTAssertEqual(
            VText.t("apple.mac.problems"),
            "Problems")
        XCTAssertEqual(
            VText.t("apple.mac.no"),
            "No")
        XCTAssertEqual(
            VText.t("apple.mac.logged_in"),
            "Logged in")
        XCTAssertEqual(
            VText.t("apple.mac.partners"),
            "Partners")
        XCTAssertEqual(
            VText.t("apple.mac.add_partner_hint"),
            "Add a partner on the Virtue website so someone receives your reports.")
        XCTAssertEqual(
            VText.t("apple.mac.yes"),
            "Yes")
        XCTAssertEqual(
            VText.t("apple.mac.account"),
            "Account")
        XCTAssertEqual(
            VText.t("apple.mac.waiting_to_upload"),
            "Waiting to upload")
        XCTAssertEqual(
            VText.t("apple.mac.first_one_soon"),
            "The first one is taken within a few minutes.")
        XCTAssertEqual(
            VText.t("apple.mac.none_yet"),
            "None yet")
        XCTAssertEqual(
            VText.t("apple.mac.screenshots"),
            "Screenshots")
        XCTAssertEqual(
            VText.t("apple.mac.starting"),
            "Starting")
        XCTAssertEqual(
            VText.t("apple.mac.background_service"),
            "Background service")
        XCTAssertEqual(
            VText.t("apple.mac.screen_recording"),
            "Screen Recording")
        XCTAssertEqual(
            VText.t("apple.mac.screen_recording_hint"),
            "Allow it so Virtue can take screenshots.")
        XCTAssertEqual(
            VText.t("apple.mac.this_mac"),
            "This Mac")
        XCTAssertEqual(
            VText.t("apple.mac.summary_waiting_daemon"),
            "Waiting for the background service to start.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_waiting_first"),
            "Waiting for the first screenshot.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_working"),
            "Everything is working. Screenshots are being taken and uploaded.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_paused"),
            "Monitoring is paused. Choose Resume Monitoring to start again.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_not_running"),
            "The background service is not running.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_log_in"),
            "Log in to start monitoring.")
        XCTAssertEqual(
            VText.t("apple.mac.summary_allow_screen_recording"),
            "Allow Screen Recording to start monitoring.")
        XCTAssertEqual(
            VText.t("apple.ios.advanced"),
            "Advanced")
        XCTAssertEqual(
            VText.t("apple.ios.capture_next_explainer"),
            "Capture Next Safari Page takes a screenshot the next time you view a page in Safari. It uploads that screenshot right away, along with anything else waiting to upload."
        )
        XCTAssertEqual(
            VText.t("apple.ios.capture_next_page"),
            "Capture Next Safari Page")
        XCTAssertEqual(
            VText.t("apple.ios.waiting_for_safari"),
            "Waiting for Safari…")
        XCTAssertEqual(
            VText.t("apple.ios.recent_errors"),
            "Recent errors")
        XCTAssertEqual(
            VText.t("apple.ios.recent_error"),
            "Recent error")
        XCTAssertEqual(
            VText.t("apple.ios.status_row"),
            "Status")
        XCTAssertEqual(
            VText.t("apple.ios.last_error"),
            "Last error")
        XCTAssertEqual(
            VText.t("apple.ios.last_page_row"),
            "Last page")
        XCTAssertEqual(
            VText.t("apple.ios.last_frame"),
            "Last frame")
        XCTAssertEqual(
            VText.t("apple.ios.last_heartbeat"),
            "Last heartbeat")
        XCTAssertEqual(
            VText.t("apple.ios.extension_status"),
            "Extension status")
        XCTAssertEqual(
            VText.t("apple.ios.permission_state"),
            "Permission state")
        XCTAssertEqual(
            VText.t("apple.ios.capture_health"),
            "Capture health")
        XCTAssertEqual(
            VText.t("apple.ios.last_skip_reason"),
            "Last skip reason")
        XCTAssertEqual(
            VText.t("apple.ios.last_attempt"),
            "Last attempt")
        XCTAssertEqual(
            VText.t("apple.ios.last_loop"),
            "Last loop")
        XCTAssertEqual(
            VText.t("apple.ios.pending_requests"),
            "Pending requests")
        XCTAssertEqual(
            VText.t("apple.ios.waiting_in_batch"),
            "Waiting in batch")
        XCTAssertEqual(
            VText.t("apple.ios.build_row"),
            "Build")
        XCTAssertEqual(
            VText.t("apple.ios.batch_window"),
            "Batch window")
        XCTAssertEqual(
            VText.t("apple.ios.capture_interval"),
            "Capture interval")
        XCTAssertEqual(
            VText.t("apple.ios.api_url"),
            "API URL")
        XCTAssertEqual(
            VText.t("apple.ios.device_id"),
            "Device ID")
        XCTAssertEqual(
            VText.t("apple.ios.none"),
            "None")
        XCTAssertEqual(
            VText.t("apple.ios.recent_problems"),
            "Recent problems")
        XCTAssertEqual(
            VText.t("apple.ios.warning"),
            "Warning")
        XCTAssertEqual(
            VText.t("apple.ios.problems"),
            "Problems")
        XCTAssertEqual(
            VText.t("apple.ios.last_upload"),
            "Last upload: {time}")
        XCTAssertEqual(
            VText.t("apple.ios.waiting_to_upload"),
            "Waiting to upload")
        XCTAssertEqual(
            VText.t("apple.ios.open_page_hint"),
            "Open a web page in Safari to take the first one.")
        XCTAssertEqual(
            VText.t("apple.ios.none_yet"),
            "None yet")
        XCTAssertEqual(
            VText.t("apple.ios.last_screenshot"),
            "Last screenshot")
        XCTAssertEqual(
            VText.t("apple.ios.last_page"),
            "Last page: {host}")
        XCTAssertEqual(
            VText.t("apple.ios.screenshots"),
            "Screenshots")
        XCTAssertEqual(
            VText.t("apple.ios.not_confirmed"),
            "Not confirmed")
        XCTAssertEqual(
            VText.t("apple.ios.access"),
            "Access")
        XCTAssertEqual(
            VText.t("apple.ios.all_and_private"),
            "All websites and Private Browsing")
        XCTAssertEqual(
            VText.t("apple.ios.allow_in_settings_hint"),
            "Allow it in Settings so Virtue can see every page.")
        XCTAssertEqual(
            VText.t("apple.ios.access_missing_list"),
            "Missing: {missing}")
        XCTAssertEqual(
            VText.t("apple.ios.private_browsing"),
            "Private Browsing")
        XCTAssertEqual(
            VText.t("apple.ios.all_websites"),
            "All websites")
        XCTAssertEqual(
            VText.t("apple.ios.turn_on_in_settings"),
            "Turn it on in Settings.")
        XCTAssertEqual(
            VText.t("apple.ios.off"),
            "Off")
        XCTAssertEqual(
            VText.t("apple.ios.safari_extension"),
            "Safari extension")
        XCTAssertEqual(
            VText.t("apple.ios.on"),
            "On")
        XCTAssertEqual(
            VText.t("apple.ios.safari_section"),
            "Safari")
        XCTAssertEqual(
            VText.t("apple.ios.partners"),
            "Partners")
        XCTAssertEqual(
            VText.t("apple.ios.nobody_receiving"),
            "Nobody is receiving your reports yet.")
        XCTAssertEqual(
            VText.t("apple.ios.no"),
            "No")
        XCTAssertEqual(
            VText.t("apple.ios.signed_in"),
            "Signed in")
        XCTAssertEqual(
            VText.t("apple.ios.device_hint"),
            "Device: {name}")
        XCTAssertEqual(
            VText.t("apple.ios.yes"),
            "Yes")
        XCTAssertEqual(
            VText.t("apple.ios.account"),
            "Account")
        XCTAssertEqual(
            VText.t("apple.ios.status_details"),
            "Status Details")
        XCTAssertEqual(
            VText.t("apple.ios.pending_screenshots", ["count": 1]),
            "1 screenshot")
        XCTAssertEqual(
            VText.t("apple.ios.pending_screenshots", ["count": 2]),
            "2 screenshots")
    }

    // CLIENT-008: the wording this section covers.
    func testCLIENT008Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.test_screenshot_failed"),
            "Test screenshot failed: {error}")
        XCTAssertEqual(
            VText.t("apple.mac.test_screenshot_waiting", ["count": 1]),
            "Taking screenshot in 1 second…")
        XCTAssertEqual(
            VText.t("apple.mac.test_screenshot_waiting", ["count": 2]),
            "Taking screenshot in 2 seconds…")
    }

    // CLIENT-011: the wording this section covers.
    func testCLIENT011Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.could_not_resume"),
            "Could not resume monitoring: {error}")
        XCTAssertEqual(
            VText.t("apple.mac.still_running"),
            "Monitoring is still running. {error}")
        XCTAssertEqual(
            VText.t("apple.mac.quit_anyway"),
            "Quit Anyway")
        XCTAssertEqual(
            VText.t("apple.mac.not_running_nothing_monitored"),
            "The background service is not running, so nothing is being monitored. {error}")
        XCTAssertEqual(
            VText.t("apple.mac.could_not_stop"),
            "Could not stop monitoring")
        XCTAssertEqual(
            VText.t("apple.ios.pause_confirm_message"),
            "This will stop monitoring on this device. People monitoring you may be alerted.")
        XCTAssertEqual(
            VText.t("apple.ios.pause_confirm_title"),
            "Pause monitoring?")
    }

    // CLIENT-015: the wording this section covers.
    func testCLIENT015Wording() {
        XCTAssertEqual(
            VText.t("apple.kit.something_went_wrong"),
            "Something went wrong in Virtue. Try again, and report an issue if it keeps happening.")
    }

    // CLIENT-016: the wording this section covers.
    func testCLIENT016Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.describe_the_issue"),
            "Please describe the issue.")
        XCTAssertEqual(
            VText.t("apple.mac.off"),
            "Off")
        XCTAssertEqual(
            VText.t("apple.mac.on"),
            "On")
        XCTAssertEqual(
            VText.t("apple.mac.send_anyway"),
            "Send Anyway")
        XCTAssertEqual(
            VText.t("apple.mac.add_email"),
            "Add Email")
        XCTAssertEqual(
            VText.t("apple.mac.no_email_warning"),
            "We can't reply to you without your email address.")
        XCTAssertEqual(
            VText.t("apple.mac.send_report"),
            "Send Report")
        XCTAssertEqual(
            VText.t("apple.mac.sending"),
            "Sending…")
        XCTAssertEqual(
            VText.t("apple.mac.logs_explainer"),
            "Includes timestamps, monitoring status, and error messages. No screenshots or window titles are included."
        )
        XCTAssertEqual(
            VText.t("apple.mac.attach_logs"),
            "Attach logs from the last two days")
        XCTAssertEqual(
            VText.t("apple.mac.contact_email"),
            "Contact email (optional)")
        XCTAssertEqual(
            VText.t("apple.mac.describe_what_happened_label"),
            "Describe what happened")
        XCTAssertEqual(
            VText.t("apple.mac.describe_what_happened_prompt"),
            "Describe what happened.")
        XCTAssertEqual(
            VText.t("apple.ios.please_describe"),
            "Please describe the issue.")
        XCTAssertEqual(
            VText.t("apple.ios.send_anyway"),
            "Send Anyway")
        XCTAssertEqual(
            VText.t("apple.ios.add_email"),
            "Add Email")
        XCTAssertEqual(
            VText.t("apple.ios.no_email_warning"),
            "We can't reply to you without your email address.")
        XCTAssertEqual(
            VText.t("apple.ios.report_an_issue"),
            "Report an Issue")
        XCTAssertEqual(
            VText.t("apple.ios.send_report"),
            "Send Report")
        XCTAssertEqual(
            VText.t("apple.ios.sending"),
            "Sending…")
        XCTAssertEqual(
            VText.t("apple.ios.logs_explainer"),
            "Includes timestamps, monitoring status, and error messages. No screenshots or window titles are included. Known tokens are redacted automatically."
        )
        XCTAssertEqual(
            VText.t("apple.ios.attach_logs"),
            "Attach logs from the last two days")
        XCTAssertEqual(
            VText.t("apple.ios.contact_email"),
            "Contact email (optional)")
        XCTAssertEqual(
            VText.t("apple.ios.email"),
            "Email")
        XCTAssertEqual(
            VText.t("apple.ios.what_happened"),
            "What happened?")
        XCTAssertEqual(
            VText.t("apple.ios.describe_the_issue"),
            "Describe the issue")
        XCTAssertEqual(
            VText.t("apple.ios.report_sent_thanks"),
            "Thanks, your report was sent to the Virtue Initiative team.")
        XCTAssertEqual(
            VText.t("apple.ios.ok"),
            "OK")
        XCTAssertEqual(
            VText.t("apple.ios.report_sent"),
            "Report Sent")
    }

    // CLIENT-024: the wording this section covers.
    func testCLIENT024Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.open_virtue"),
            "Open Virtue")
    }

    // CLIENT-025: the wording this section covers.
    func testCLIENT025Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.quit_and_reopen_note"),
            "If macOS asks to quit and reopen Virtue, either choice works.")
        XCTAssertEqual(
            VText.t("apple.mac.screen_recording_image_label"),
            "Privacy & Security settings, Screen Recording, with Virtue turned on")
        XCTAssertEqual(
            VText.t("apple.mac.open_system_settings"),
            "Open System Settings")
        XCTAssertEqual(
            VText.t("apple.mac.open_privacy_settings_steps"),
            "Open Privacy & Security, then Screen Recording. Turn on **Virtue**.")
        XCTAssertEqual(
            VText.t("apple.mac.turn_on_virtue"),
            "Turn on Virtue")
        XCTAssertEqual(
            VText.t("apple.mac.cant_screenshot_without_permission"),
            "Virtue can't take screenshots until you allow Screen Recording.")
        XCTAssertEqual(
            VText.t("apple.mac.allow_screen_recording"),
            "Allow Screen Recording")
        XCTAssertEqual(
            VText.t("apple.mac.allow_screen_recording_for_feature"),
            "Allow Screen Recording to use this feature")
    }

    // CLIENT-026: the wording this section covers.
    func testCLIENT026Wording() {
        XCTAssertEqual(
            VText.t("apple.mac.latest_version"),
            "This is the latest version of Virtue.")
        XCTAssertEqual(
            VText.t("apple.mac.no_updates_title"),
            "No updates found")
        XCTAssertEqual(
            VText.t("apple.mac.no_updates_status"),
            "No updates found.")
        XCTAssertEqual(
            VText.t("apple.mac.update_found"),
            "Update found; installing…")
        XCTAssertEqual(
            VText.t("apple.mac.update_check_failed"),
            "Update check failed")
        XCTAssertEqual(
            VText.t("apple.mac.update_check_failed_status"),
            "Update check failed: {error}")
        XCTAssertEqual(
            VText.t("apple.mac.update_failed_message"),
            "Virtue couldn't install version {version}. It will try again at the next update check."
        )
        XCTAssertEqual(
            VText.t("apple.mac.update_failed_title"),
            "Update didn't install")
        XCTAssertEqual(
            VText.t("apple.mac.updated_message"),
            "Virtue is now on the latest version, {version}.")
        XCTAssertEqual(
            VText.t("apple.mac.updated_title"),
            "Virtue updated")
        XCTAssertEqual(
            VText.t("apple.mac.checking_for_updates"),
            "Checking for updates…")
    }

    // CLIENT-032: the wording this section covers.
    func testCLIENT032Wording() {
        XCTAssertEqual(
            VText.t("apple.ios.review_changes"),
            "Review Changes")
        XCTAssertEqual(
            VText.t("apple.ios.ask_again"),
            "Ask Again")
        XCTAssertEqual(
            VText.t("apple.ios.try_again"),
            "Try Again")
        XCTAssertEqual(
            VText.t("apple.ios.age_detail_update"),
            "Virtue has changed since you last used it. The law in your region requires you to review the change before you continue."
        )
        XCTAssertEqual(
            VText.t("apple.ios.age_detail_parental"),
            "Virtue has changed since you last used it. The law in your region requires a parent or guardian to approve the change. Ask them to approve the request on their device."
        )
        XCTAssertEqual(
            VText.t("apple.ios.age_detail_not_shared"),
            "The law in your region requires Virtue to check your age range. Tap Try Again and share your age range when asked."
        )
        XCTAssertEqual(
            VText.t("apple.ios.age_detail_under_minimum"),
            "Your Apple Account shows you are under 13, so you can't use Virtue on this device.")
        XCTAssertEqual(
            VText.t("apple.ios.age_headline_update"),
            "Review what changed.")
        XCTAssertEqual(
            VText.t("apple.ios.age_headline_parental"),
            "Waiting for a parent or guardian.")
        XCTAssertEqual(
            VText.t("apple.ios.age_headline_not_shared"),
            "Share your age range to continue.")
        XCTAssertEqual(
            VText.t("apple.ios.age_headline_under_minimum"),
            "Virtue is for people 13 and older.")
        XCTAssertEqual(
            VText.t("apple.ios.checking_age"),
            "Checking your age range.")
        XCTAssertEqual(
            VText.t("apple.ios.age_rating_changed"),
            "Virtue's App Store age rating changed.")
        XCTAssertEqual(
            VText.t("apple.ios.screen_time_note"),
            "If Allow Extension is grayed out or won't stay on, Screen Time restrictions are blocking it. Whoever knows your Screen Time passcode can open Settings, tap Screen Time, and turn off Content & Privacy Restrictions. Turn on the extension, then turn the restrictions back on."
        )
        XCTAssertEqual(
            VText.t("apple.ios.step_label"),
            "Step {number}")
        XCTAssertEqual(
            VText.t("apple.ios.step_done_label"),
            "Step {number}, done")
        XCTAssertEqual(
            VText.t("apple.ios.check_off"),
            "The extension is turned off. Turn it on with the Turn on the Safari extension step.")
        XCTAssertEqual(
            VText.t("apple.ios.check_on"),
            "The extension is on.")
        XCTAssertEqual(
            VText.t("apple.ios.check_no_answer"),
            "No answer yet. On the check page, tap Back to Virtue to see the result.")
        XCTAssertEqual(
            VText.t("apple.ios.check_extension"),
            "Check Extension")
        XCTAssertEqual(
            VText.t("apple.ios.open_settings"),
            "Open Settings")
        XCTAssertEqual(
            VText.t("apple.ios.extension_path"),
            "Safari, Extensions, Virtue Safari Capture")
        XCTAssertEqual(
            VText.t("apple.ios.extension_path_apps"),
            "Apps, Safari, Extensions, Virtue Safari Capture")
        XCTAssertEqual(
            VText.t("apple.ios.reopen_path"),
            "Open the Virtue Safari Capture page in Settings again ({path}).")
        XCTAssertEqual(
            VText.t("apple.ios.reopen_direct"),
            "Tap Open Settings to go back to the Virtue Safari Capture settings.")
        XCTAssertEqual(
            VText.t("apple.ios.open_settings_scroll"),
            "Tap Open Settings. If Settings shows Virtue's page, tap the back button at the top left. Then scroll down and tap Safari."
        )
        XCTAssertEqual(
            VText.t("apple.ios.open_settings_apps"),
            "Tap Open Settings. If Settings shows Virtue's page, tap the back button at the top left. Then tap Safari in the list of apps."
        )
        XCTAssertEqual(
            VText.t("apple.ios.open_settings_direct"),
            "Tap Open Settings. It opens Safari's settings for the Virtue extension.")
        XCTAssertEqual(
            VText.t("apple.ios.step_come_back"),
            "Come back to Virtue. This step turns green once the check page reports that the extension is on."
        )
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_check"),
            "Tap Check Extension. Safari opens a page that shows whether the extension is on.")
        XCTAssertEqual(
            VText.t("apple.ios.step_close_safari"),
            "Close Safari completely. Swipe up from the bottom of the screen and pause, then swipe Safari up and away."
        )
        XCTAssertEqual(
            VText.t("apple.ios.step_allow_private"),
            "Turn on Allow in Private Browsing.")
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_allow"),
            "Tap Allow.")
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_all_websites"),
            "Under Permissions, tap All Websites.")
        XCTAssertEqual(
            VText.t("apple.ios.step_seen_next_time"),
            "Virtue sees this the next time you open Safari.")
        XCTAssertEqual(
            VText.t("apple.ios.step_allow_extension"),
            "Turn on Allow Extension.")
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_capture_if_list"),
            "If Safari shows a list of extensions, tap Virtue Safari Capture.")
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_capture"),
            "Tap Virtue Safari Capture.")
        XCTAssertEqual(
            VText.t("apple.ios.step_tap_extensions"),
            "Scroll down and tap Extensions.")
        XCTAssertEqual(
            VText.t("apple.ios.step_enter_credentials"),
            "Enter your Virtue email and password on the home screen, then tap Sign In.")
        XCTAssertEqual(
            VText.t("apple.ios.next"),
            "Next")
        XCTAssertEqual(
            VText.t("apple.ios.back"),
            "Back")
        XCTAssertEqual(
            VText.t("apple.ios.step_of"),
            "Step {number} of {total}")
        XCTAssertEqual(
            VText.t("apple.ios.setup_not_finished"),
            "Setup not finished")
        XCTAssertEqual(
            VText.t("apple.ios.safari_permission_needed"),
            "Safari permission needed")
        XCTAssertEqual(
            VText.t("apple.ios.expands_step"),
            "Expands the step")
        XCTAssertEqual(
            VText.t("apple.ios.collapses_step"),
            "Collapses the step")
        XCTAssertEqual(
            VText.t("apple.ios.collapsed"),
            "Collapsed")
        XCTAssertEqual(
            VText.t("apple.ios.expanded"),
            "Expanded")
        XCTAssertEqual(
            VText.t("apple.ios.setup_steps"),
            "Setup Steps")
        XCTAssertEqual(
            VText.t("apple.ios.see_steps_on_website"),
            "See these steps on the website")
        XCTAssertEqual(
            VText.t("apple.ios.only_after_extension"),
            "Virtue only works after the Safari extension is turned on.")
        XCTAssertEqual(
            VText.t("apple.ios.every_step_done"),
            "Every step is done. Virtue monitors Safari while you browse.")
        XCTAssertEqual(
            VText.t("apple.ios.reports_off"),
            "Safari reports this is turned off.")
        XCTAssertEqual(
            VText.t("apple.ios.reports_not_allowed"),
            "Safari reports this is not allowed.")
        XCTAssertEqual(
            VText.t("apple.ios.cant_check"),
            "Virtue can't check this setting. Make sure it's on.")
        XCTAssertEqual(
            VText.t("apple.ios.last_heard"),
            "Last heard from Safari {time}.")
        XCTAssertEqual(
            VText.t("apple.ios.last_page_seen"),
            "Last web page seen {time}.")
        XCTAssertEqual(
            VText.t("apple.ios.reported_off"),
            "The extension was turned off when Virtue checked {time}.")
        XCTAssertEqual(
            VText.t("apple.ios.step_try"),
            "Check that it works")
        XCTAssertEqual(
            VText.t("apple.ios.step_private"),
            "Allow it in Private Browsing")
        XCTAssertEqual(
            VText.t("apple.ios.step_all_websites"),
            "Allow it on all websites")
        XCTAssertEqual(
            VText.t("apple.ios.step_turn_on"),
            "Turn on the Safari extension")
        XCTAssertEqual(
            VText.t("apple.ios.step_sign_in"),
            "Sign in")
    }

    // CLIENT-038: the wording this section covers.
    func testCLIENT038Wording() {
        XCTAssertEqual(
            VText.t("apple.kit.license_notices"),
            "License notices")
        XCTAssertEqual(
            VText.t("apple.kit.notices_missing"),
            "The license notices are missing from this build. They are at https://github.com/virtue-initiative/virtue-initiative."
        )
    }

    // CLIENT-039: the wording this section covers.
    func testCLIENT039Wording() {
        XCTAssertEqual(
            VText.t("apple.kit.expands_section"),
            "Expands the section")
        XCTAssertEqual(
            VText.t("apple.kit.collapses_section"),
            "Collapses the section")
        XCTAssertEqual(
            VText.t("apple.kit.collapsed"),
            "Collapsed")
        XCTAssertEqual(
            VText.t("apple.kit.expanded"),
            "Expanded")
    }
}
