package org.virtueinitiative.virtue

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

// CORE-030: the app's requests and the core's replies, as the JSON the core
// reads and writes.
class CoreRequestTest {
    @Test
    fun requestsWithoutFieldsAreBareNames() {
        assertEquals("\"Status\"", CoreRequest.STATUS)
        assertEquals("\"Logout\"", CoreRequest.LOGOUT)
        assertEquals("\"ForceCapture\"", CoreRequest.FORCE_CAPTURE)
    }

    // CLIENT-034: a blank server box means the default server, so no `server`.
    @Test
    fun loginLeavesOutABlankServer() {
        val login = JSONObject(CoreRequest.login("a@b.c", "pw", "Pixel 8", "  ")).getJSONObject("Login")
        assertEquals("a@b.c", login.getString("email"))
        assertEquals("Pixel 8", login.getString("device_name"))
        assertFalse(login.has("server"))

        val custom = JSONObject(CoreRequest.login("a@b.c", "pw", "Pixel 8", " virtue.example.org "))
        assertEquals("virtue.example.org", custom.getJSONObject("Login").getString("server"))
    }

    @Test
    fun reportIssueLeavesOutABlankContactEmail() {
        val report = JSONObject(CoreRequest.reportIssue("It froze.", " ", true)).getJSONObject("ReportIssue")
        assertEquals("It froze.", report.getString("message"))
        assertEquals(true, report.getBoolean("include_logs"))
        assertFalse(report.has("contact_email"))
    }

    @Test
    fun readsEachKindOfReply() {
        val ack = CoreReply.parse("\"Ack\"")
        assertEquals("Ack", ack.kind)
        assertNull(ack.errorMessage)

        val status = CoreReply.parse("""{"Status":{"status":{"is_authenticated":true}}}""")
        assertEquals(true, status.body?.getJSONObject("status")?.getBoolean("is_authenticated"))

        val error = CoreReply.parse("""{"Error":{"code":"failed","message":"Invalid email or password"}}""")
        assertEquals("Invalid email or password", error.errorMessage)
        assertEquals("request failed", CoreReply.parse("""{"Error":{"code":"failed","message":""}}""").errorMessage)
    }
}
