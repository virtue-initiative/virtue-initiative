package org.virtueinitiative.virtue

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

// CLIENT-040: the reminder shows while signed in with an unconfirmed email, and nowhere else.
class ConfirmEmailReminderTest {
    private fun email(status: String) = unconfirmedEmail(JSONObject(status))

    @Test
    fun showsTheEmailWhileItIsUnconfirmed() {
        assertEquals(
            "ada@example.org",
            email("""{"is_authenticated":true,"account_email":"ada@example.org","email_unconfirmed":true}"""),
        )
    }

    @Test
    fun showsNothingWhenConfirmedUnknownOrSignedOut() {
        assertEquals(null, email("""{"is_authenticated":true,"account_email":"a@b.c","email_unconfirmed":false}"""))
        assertEquals(null, email("""{"is_authenticated":true,"account_email":"a@b.c","email_unconfirmed":null}"""))
        assertEquals(null, email("""{"is_authenticated":true,"account_email":"a@b.c"}"""))
        assertEquals(null, email("""{"is_authenticated":false,"account_email":"a@b.c","email_unconfirmed":true}"""))
    }

    // CLIENT-040: the main view picks it up without a restart once the status changes.
    @Test
    fun theMainViewRebuildsWhenTheReminderAppearsOrGoes() {
        val base = """"is_authenticated":true,"account_email":"a@b.c""""
        val with = homeScreenKey("ACTIVE", JSONObject("""{$base,"email_unconfirmed":true}"""), false)
        val without = homeScreenKey("ACTIVE", JSONObject("""{$base,"email_unconfirmed":false}"""), false)
        assertNotEquals(with, without)
    }
}
