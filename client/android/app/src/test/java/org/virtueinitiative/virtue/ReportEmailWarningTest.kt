package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

// CLIENT-016: Send warns first only when signed out with a blank contact email.
class ReportEmailWarningTest {
    @Test
    fun warnsOnlyWhenNoOneCanReply() {
        assertEquals(true, needsEmailWarning(signedIn = false, contactEmail = " "))
        assertEquals(false, needsEmailWarning(signedIn = false, contactEmail = "sam@example.org"))
        assertEquals(false, needsEmailWarning(signedIn = true, contactEmail = ""))
    }
}
