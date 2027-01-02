package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class DialogTextTest {
    // CLIENT-005: the sign-out dialog and its failure message.
    // CLIENT-011: the pause and resume dialogs.
    // CLIENT-016: the Report an Issue dialogs.
    @Test
    fun saysExactlyThis() {
        val strings = stringResources()
        mapOf(
            "common_sign_out_confirm_title" to "Sign out?",
            "common_sign_out_confirm_message" to "Signing out will deactivate this device and stop monitoring. Anyone monitoring you may be alerted. Signing back in will restore this device and alert them again.",
            "dialog_sign_out_failed_title" to "Could not sign out",
            "common_pause_confirm_title" to "Pause monitoring?",
            "common_pause_confirm_message" to "This will stop monitoring on this device. People monitoring you may be alerted.",
            "dialog_pause_confirm" to "Pause",
            "dialog_pause_failed_title" to "Could not pause monitoring",
            "dialog_resume_title" to "Resume monitoring?",
            "dialog_resume_message" to "Resume monitoring on this device?",
            "dialog_resume_confirm" to "Resume",
            "dialog_resume_failed_title" to "Could not resume monitoring",
            "common_cancel" to "Cancel",
            "dialog_report_bug_title" to "Report an issue",
            "common_describe_issue" to "Describe the issue",
            "common_describe_issue_required" to "Please describe the issue.",
            "common_report_no_email" to "We won't be able to reply to you without your email address.",
            "report_bug_send_failed" to "Failed to send the report.",
            "dialog_report_sent_title" to "Report sent",
            "common_report_sent_thanks" to "Thanks, your report has been sent to the Virtue Initiative team.",
        ).forEach { (name, text) -> assertEquals(name, text, strings[name]) }
    }
}
