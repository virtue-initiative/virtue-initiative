package org.virtueinitiative.virtue

import java.io.File
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

// CORE-031: the requests the app builds and the replies it reads match the
// shared examples in client/core/vectors/requests.json.
class CoreRequestTest {
    private val failedSentence =
        "Something went wrong in Virtue. Try again, and report an issue if it keeps happening."

    // The app reads the sentence from its resources at startup.
    @Before
    fun loadFailedMessage() {
        CoreReply.failedMessage = stringResources().getValue("common_something_went_wrong")
    }

    private val vectors = JSONObject(File("../../core/vectors/requests.json").readText())

    private fun example(group: String, name: String): Any = vectors.getJSONObject(group).get(name)

    /** Compares as JSON values, so key order does not matter. */
    private fun assertSameJson(expected: Any, actual: String) {
        val parsed = JSONTokener(actual).nextValue()
        assertTrue("expected $expected, got $actual", same(expected, parsed))
    }

    private fun same(a: Any?, b: Any?): Boolean =
        when {
            a is JSONObject && b is JSONObject ->
                a.keySet() == b.keySet() && a.keySet().all { same(a.get(it), b.get(it)) }
            a is Number && b is Number -> a.toDouble() == b.toDouble()
            else -> a == b
        }

    private fun reply(name: String): CoreReply {
        val value = example("replies", name)
        return CoreReply.parse(if (value is String) JSONObject.quote(value) else value.toString())
    }

    @Test
    fun buildsTheExampleRequests() {
        assertSameJson(example("requests", "status"), CoreRequest.STATUS)
        assertSameJson(example("requests", "logout"), CoreRequest.LOGOUT)
        assertSameJson(example("requests", "force_capture"), CoreRequest.FORCE_CAPTURE)
        assertSameJson(example("requests", "note_user_start"), CoreRequest.NOTE_USER_START)
        assertSameJson(
            example("requests", "login"),
            CoreRequest.login("ada@example.org", "correct horse", "Ada's laptop", "virtue.example.org"),
        )
        assertSameJson(
            example("requests", "login_default_server"),
            CoreRequest.login("ada@example.org", "correct horse", "Ada's laptop", null),
        )
        assertSameJson(example("requests", "note_user_stop"), CoreRequest.noteUserStop("tray_stop_monitoring"))
        assertSameJson(
            example("requests", "report_issue"),
            CoreRequest.reportIssue("Monitoring stopped after an update.", "ada@example.org", true),
        )
        assertSameJson(
            example("requests", "report_issue_anonymous"),
            CoreRequest.reportIssue("Monitoring stopped after an update.", " ", false),
        )
    }

    @Test
    fun readsTheExampleReplies() {
        assertEquals("dev_0123", reply("logged_in").body?.getString("device_id"))

        val ack = reply("ack")
        assertEquals("Ack", ack.kind)
        assertNull(ack.errorMessage)

        // The fields the app reads from the status.
        val status = reply("status").body!!.getJSONObject("status")
        assertEquals(true, status.getBoolean("is_authenticated"))
        assertEquals("ada@example.org", status.getString("account_email"))
        assertEquals("dev_0123", status.getString("device_id"))
        assertEquals(true, status.getBoolean("monitoring_stopped"))
        assertEquals("paused", status.getString("headline"))
        assertEquals(1765000002000L, status.getLong("last_screenshot_at_ms"))
        assertEquals("virtue.example.org", status.getString("remembered_server"))
        assertEquals("https://app.example.org", status.getString("web_app_url"))
        assertEquals("urgent", status.getJSONObject("announcement").getString("level"))
        assertEquals("Screen locked or screensaver active", status.getString("last_skip_message"))
        assertEquals(5, status.getInt("protocol_version"))

        val captured = reply("captured")
        assertEquals("Captured", captured.kind)
        assertEquals("not_captured", captured.body?.getString("outcome"))
        assertEquals("No screenshot was taken because the screen was locked.", captured.body?.getString("message"))
        assertEquals("paused", reply("captured_paused").body?.getString("outcome"))

        assertEquals("Sign in failed. Server error.", reply("error").errorMessage)
        assertEquals("not_running", reply("error_not_running").body?.getString("code"))
        assertEquals(failedSentence, CoreReply.parse("""{"Error":{"code":"failed","message":""}}""").errorMessage)
    }

    // CLIENT-015: a reply the app cannot read is a `failed` error with CORE-032's sentence,
    // and the cause is kept in the details, never on the screen.
    @Test
    fun anUnreadableReplyIsAFailedErrorWithTheCauseInTheDetails() {
        val reply = CoreReply.unreadable(IllegalStateException("not a reply: <html>"))
        assertEquals("Error", reply.kind)
        assertEquals("failed", reply.body?.getString("code"))
        assertEquals(failedSentence, reply.errorMessage)
        assertTrue(reply.body!!.getString("details").contains("not a reply: <html>"))
    }
}
