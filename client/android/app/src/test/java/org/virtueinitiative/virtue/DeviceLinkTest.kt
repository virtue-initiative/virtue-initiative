package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.json.JSONObject

// CORE-036, CLIENT-004: what the sign-in wait does with each answer.
class DeviceLinkTest {
    private val expires = 10_000L

    private fun failed(code: String, message: String = "message") = LinkAnswer.Failed(code, message)

    private fun step(answer: LinkAnswer, now: Long = 1_000L, cancelled: Boolean = false) =
        DeviceLink.nextStep(answer, now, expires, cancelled)

    // CLIENT-004: a pending link keeps waiting.
    @Test
    fun linkPendingKeepsWaiting() {
        assertEquals(LinkStep.KeepWaiting(null), step(failed("link_pending")))
        assertEquals(LinkStep.KeepWaiting(null), step(failed("link_pending"), now = expires + 1))
    }

    // CLIENT-004: no other error ends the wait before the link has expired.
    @Test
    fun otherErrorsKeepWaitingUntilTheLinkExpires() {
        for (code in listOf("cannot_reach_server", "internal_error")) {
            val down = failed(code, "Server error.")
            assertEquals(LinkStep.KeepWaiting("Server error."), step(down, now = expires - 1))
            assertEquals(LinkStep.End(DeviceLink.EXPIRED_MESSAGE), step(down, now = expires))
        }
        assertEquals("The sign-in code expired. Start again.", DeviceLink.EXPIRED_MESSAGE)
    }

    // CLIENT-004: an expired link ends the wait with the core's message.
    @Test
    fun anExpiredLinkEndsWithTheCoresMessage() {
        assertEquals(
            LinkStep.End("The sign-in code expired. Start again."),
            step(failed("link_expired", "The sign-in code expired. Start again.")),
        )
    }

    @Test
    fun loggedInSignsIn() {
        assertEquals(LinkStep.SignedIn, step(LinkAnswer.LoggedIn))
    }

    // CLIENT-004: Cancel stops quietly, but an answer already in flight that says LoggedIn still signs in.
    @Test
    fun cancelEndsQuietlyUnlessTheAnswerWasLoggedIn() {
        assertEquals(LinkStep.End(null), step(failed("link_pending"), cancelled = true))
        assertEquals(LinkStep.End(null), step(failed("server_error"), cancelled = true))
        assertEquals(LinkStep.End(null), step(failed("cannot_reach_server"), cancelled = true))
        assertEquals(LinkStep.SignedIn, step(LinkAnswer.LoggedIn, cancelled = true))
    }

    // CORE-036: the answer comes from the core's reply, with its code and message as they are.
    @Test
    fun readsTheAnswerFromAReply() {
        assertEquals(LinkAnswer.LoggedIn, DeviceLink.answerOf(CoreReply.parse("""{"LoggedIn":{"device_id":"d"}}""")))
        assertEquals(
            LinkAnswer.Failed("link_pending", "Waiting."),
            DeviceLink.answerOf(CoreReply.parse("""{"Error":{"code":"link_pending","message":"Waiting."}}""")),
        )
        assertEquals(
            LinkAnswer.Failed("failed", CoreReply.FAILED_MESSAGE),
            DeviceLink.answerOf(CoreReply.parse("\"Ack\"")),
        )
    }

    // CLIENT-004: the sentence names the page without its scheme.
    @Test
    fun enterUrlIsShownWithoutItsScheme() {
        assertEquals("app.example.org/link", DeviceLink.withoutScheme("https://app.example.org/link"))
        assertEquals("localhost:8787/link", DeviceLink.withoutScheme("http://localhost:8787/link"))
    }

    // CLIENT-004: a screen reader reads the code letter by letter.
    @Test
    fun spokenCodeSpellsEachLetter() {
        assertEquals("W D J B, M J H T", DeviceLink.spokenCode("WDJB-MJHT"))
    }

    // CORE-036: the poll interval is at least a second, and the device code never reaches a log line.
    @Test
    fun theLinkPollsNoFasterThanOnceASecondAndHidesItsDeviceCode() {
        val body = JSONObject(
            """{"link":{"device_code":"dlt_secret","user_code":"AB-CD","link_url":"u","signup_url":"s","enter_url":"e","expires_at_ms":5,"poll_interval_seconds":0}}"""
        )
        val link = PendingLink.fromReplyBody(body)!!
        assertEquals(1000L, link.pollIntervalMs)
        assertFalse(link.toString().contains("dlt_secret"))
        assertNull(PendingLink.fromReplyBody(JSONObject("{}")))
    }
}
