package org.virtueinitiative.virtue

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

// CLIENT-030: the main screen rebuilds when something it draws changes, and
// only then, so the sign-in form keeps what the user is typing into.
class HomeScreenTest {
    private val base =
        """{"is_authenticated":true,"last_screenshot_at_ms":1000,"partner_count":1"""

    private fun screen(fields: String = "", focus: HomeFocus = HomeFocus.STATUS) =
        HomeScreen.of(
            JSONObject("$base$fields}"),
            HomeHeadline.ACTIVE,
            focus,
            permissionsGranted = false,
            formatClock = Long::toString,
        )

    // CLIENT-033: a new announcement shows with no restart.
    @Test
    fun changesWhenTheAnnouncementChanges() {
        fun announced(message: String, level: String) =
            screen(""","announcement":{"message":"$message","url":null,"level":"$level"}""")
        val urgent = announced("Update", "urgent")

        assertNotEquals(screen(), urgent)
        assertNotEquals(urgent, announced("Update", "warning"))
        assertNotEquals(urgent, announced("Update now", "urgent"))
        assertEquals(urgent, announced("Update", "urgent"))
    }

    // CLIENT-034: "Add partners" follows the server's own web app.
    @Test
    fun changesWhenTheWebAppUrlChanges() {
        val own = screen(""","web_app_url":"https://virtue.example"""")

        assertEquals("https://virtue.example/partners", own.partnersUrl)
        assertNotEquals(screen(), own)
    }

    @Test
    fun staysTheSameWhenOnlyTheLoopHasRunAgain() {
        assertEquals(screen(""","last_loop_at_ms":1"""), screen(""","last_loop_at_ms":2"""))
    }

    @Test
    fun theSignInFormIgnoresWhatOnlyTheStatusScreenDraws() {
        assertEquals(
            screen(focus = HomeFocus.SIGN_IN),
            screen(""","web_app_url":"https://virtue.example"""", focus = HomeFocus.SIGN_IN),
        )
    }
}
