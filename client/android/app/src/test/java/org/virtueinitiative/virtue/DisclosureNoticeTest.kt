package org.virtueinitiative.virtue

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class DisclosureNoticeTest {
    // CLIENT-037: one notification for a new disclosure, only on Android 14 and
    // later, only when signed in, and counted only when Android would show it.
    @Test
    fun isPostedOnceForANewDisclosure() {
        data class Case(
            val name: String,
            val expected: Boolean,
            val sdk: Int = 34,
            val signedIn: Boolean = true,
            val accepted: Boolean = false,
            val handled: Int = 0,
            val canShow: Boolean = true,
        )
        listOf(
            Case("after the update", true),
            Case("a later Android", true, sdk = 36),
            Case("an older disclosure was handled", true, handled = 1),
            Case("Android 13", false, sdk = 33),
            Case("signed out", false, signedIn = false),
            Case("already accepted", false, accepted = true),
            Case("already posted or answered", false, handled = 2),
            Case("notifications off", false, canShow = false),
        ).forEach {
            assertEquals(
                it.name,
                it.expected,
                DisclosureNotice.isDue(it.sdk, it.signedIn, it.accepted, it.handled, it.canShow),
            )
        }
    }

    // CLIENT-037: the words are safe on a lock screen, and say nothing changes yet.
    @Test
    fun saysNothingPrivateOnALockScreen() {
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/res/values/strings.xml")).getElementsByTagName("string")
        val notice = (0 until nodes.length).map { nodes.item(it) as Element }
            .filter { it.getAttribute("name").startsWith("disclosure_notice_") }
            .map { it.textContent }
        assertEquals(2, notice.size)
        assertTrue(notice.any { "Nothing changes until you agree." in it })
        for (word in listOf("partner", "private", "incognito", "browser", "alert")) {
            assertFalse(word, notice.any { it.contains(word, ignoreCase = true) })
        }
    }
}
