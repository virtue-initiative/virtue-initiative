package org.virtueinitiative.virtue

import java.io.File
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// CORE-031: the requests the app builds and the replies it reads match the
// shared examples in client/core/vectors/requests.json.
class CoreRequestTest {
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
        assertEquals(1765000002000L, status.getLong("last_screenshot_at_ms"))
        assertEquals("virtue.example.org", status.getString("remembered_server"))
        assertEquals("https://app.example.org", status.getString("web_app_url"))
        assertEquals("urgent", status.getJSONObject("announcement").getString("level"))
        assertEquals(2, status.getInt("protocol_version"))

        val captured = reply("captured")
        assertEquals("Captured", captured.kind)
        assertEquals("not_captured", captured.body?.getString("outcome"))
        assertEquals("No screenshot was taken because the screen was locked.", captured.body?.getString("message"))

        assertEquals("Sign in failed. Server error.", reply("error").errorMessage)
        assertEquals("not_running", reply("error_not_running").body?.getString("code"))
        assertEquals(CoreReply.FAILED_MESSAGE, CoreReply.parse("""{"Error":{"code":"failed","message":""}}""").errorMessage)
    }

    // CORE-032: the cause of an unreadable state file is in `details`, not the message,
    // and the sign-in recovery that wipes core-data must still see it, but only for the
    // core's own `failed` code, never for a server's error carrying the same text.
    @Test
    fun unreadableStateIsFoundInTheDetailsOfAnErrorReply() {
        val reply = CoreReply.parse(
            """{"Error":{"code":"failed","message":"Something went wrong.","details":"serialization error: bad"}}""",
        )
        assertTrue(reply.isUnreadableState)
        assertEquals("Something went wrong.", reply.errorMessage)
        val other = CoreReply.parse("""{"Error":{"code":"invalid_credentials","message":"Wrong password."}}""")
        assertTrue(!other.isUnreadableState)
        val fromServer = CoreReply.parse(
            """{"Error":{"code":"invalid_request","message":"That request isn't valid.","details":"serialization error: bad"}}""",
        )
        assertTrue(!fromServer.isUnreadableState)
        assertTrue(!CoreReply.parse(""""Ack"""").isUnreadableState)
    }

    // CLIENT-015: a reply the app cannot read is a `failed` error with CORE-032's sentence,
    // and the cause is kept in the details, never on the screen.
    @Test
    fun anUnreadableReplyIsAFailedErrorWithTheCauseInTheDetails() {
        val reply = CoreReply.unreadable(IllegalStateException("not a reply: <html>"))
        assertEquals("Error", reply.kind)
        assertEquals("failed", reply.body?.getString("code"))
        assertEquals(CoreReply.FAILED_MESSAGE, reply.errorMessage)
        assertTrue(reply.body!!.getString("details").contains("not a reply: <html>"))
    }
}
