package org.virtueinitiative.virtue

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

// CLIENT-016: the contact email is prefilled with the status's account email,
// and left empty when the status has none.
class AccountEmailTest {
    @Test
    fun prefillsTheStatusAccountEmail() {
        assertEquals("sam@example.org", accountEmail(JSONObject("""{"account_email":"sam@example.org"}""")))
        for (status in listOf("{}", """{"account_email":null}""")) {
            assertEquals(status, "", accountEmail(JSONObject(status)))
        }
    }
}
