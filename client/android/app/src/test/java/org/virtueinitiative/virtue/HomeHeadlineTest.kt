package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class HomeHeadlineTest {
    // CLIENT-006, CORE-010: each core headline reads as its own row.
    @Test
    fun followsTheCoreHeadline() {
        val cases = mapOf(
            "signed_out" to HomeHeadline.SIGNED_OUT,
            "paused" to HomeHeadline.PAUSED,
            "needs_attention" to HomeHeadline.NEEDS_ATTENTION,
            "active" to HomeHeadline.ACTIVE,
            "waiting" to HomeHeadline.WAITING,
        )
        for ((core, expected) in cases) {
            assertEquals(core, expected, HomeHeadline.of(accessibilityConnected = true, coreHeadline = core, loopRunning = true))
        }
    }

    // CLIENT-006, CLIENT-030: Accessibility off comes first, and a stopped loop comes after
    // signed out and paused.
    @Test
    fun putsTheAndroidRowsAroundTheCoreHeadline() {
        for (core in listOf("signed_out", "paused", "needs_attention", "active", "waiting")) {
            assertEquals(HomeHeadline.A11Y_OFF, HomeHeadline.of(accessibilityConnected = false, coreHeadline = core, loopRunning = true))
        }
        assertEquals(HomeHeadline.SIGNED_OUT, HomeHeadline.of(true, "signed_out", loopRunning = false))
        assertEquals(HomeHeadline.PAUSED, HomeHeadline.of(true, "paused", loopRunning = false))
        for (core in listOf("needs_attention", "active", "waiting")) {
            assertEquals(HomeHeadline.NOT_RUNNING, HomeHeadline.of(true, core, loopRunning = false))
        }
    }
}
