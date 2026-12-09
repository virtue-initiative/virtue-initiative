package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class HomeHeadlineTest {
    private fun of(
        accessibilityConnected: Boolean = true,
        signedIn: Boolean = true,
        paused: Boolean = false,
        loopEnabled: Boolean = true,
        captureFailing: Boolean = false,
        hasScreenshot: Boolean = false,
    ) = HomeHeadline.of(accessibilityConnected, signedIn, paused, loopEnabled, captureFailing, hasScreenshot)

    // CLIENT-006: the headline is the first state that matches.
    @Test
    fun firstMatchWins() {
        assertEquals(HomeHeadline.A11Y_OFF, of(accessibilityConnected = false, signedIn = false, paused = true, captureFailing = true))
        assertEquals(HomeHeadline.SIGNED_OUT, of(signedIn = false, paused = true, captureFailing = true))
        assertEquals(HomeHeadline.PAUSED, of(paused = true, captureFailing = true, hasScreenshot = true))
        assertEquals(HomeHeadline.NEEDS_ATTENTION, of(captureFailing = true, hasScreenshot = true))
        assertEquals(HomeHeadline.ACTIVE, of(hasScreenshot = true))
        assertEquals(HomeHeadline.WAITING, of())
    }
}
