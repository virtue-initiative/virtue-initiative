package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class SignOutOutcomeTest {
    private fun run(error: String?): List<String> {
        val calls = mutableListOf<String>()
        finishSignOut(error, { calls += "signedOut" }, { calls += "error:$it" })
        return calls
    }

    // CLIENT-005: a failed sign-out shows the error and changes nothing else.
    @Test
    fun failedSignOutOnlyShowsTheError() {
        assertEquals(listOf("error:disk full"), run("disk full"))
    }

    // CLIENT-005: a sign-out that worked stops monitoring and clears the form.
    @Test
    fun successfulSignOutCleansUp() {
        assertEquals(listOf("signedOut"), run(null))
    }
}
