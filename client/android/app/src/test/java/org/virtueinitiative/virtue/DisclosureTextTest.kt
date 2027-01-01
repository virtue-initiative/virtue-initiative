package org.virtueinitiative.virtue

import org.junit.Assert.assertTrue
import org.junit.Test

class DisclosureTextTest {
    private val strings = stringResources()

    // CLIENT-037: Google Play turned down a disclosure that left out the data types
    // declared in Play Console, so the text names them in Google's own words.
    @Test
    fun namesWhatIsCollectedHowAndWhen() {
        val everyPhone = listOf("intro", "content", "when", "shared")
            .joinToString(" ") { strings.getValue("a11y_disclosure_$it") }
        for (phrase in listOf(
            "AccessibilityService API",
            "screenshots of your screen",
            "photos",
            "other user-generated content",
            "even when the app is closed or not in use",
            "the partners you choose",
        )) {
            assertTrue(phrase, phrase in everyPhone)
        }
    }

    // CLIENT-037: everyone who accepted an older text is asked again, and so is
    // someone who upgrades to Android 14, whose text covers one more check.
    @Test
    fun asksAgainAfterAnOlderDisclosure() {
        assertTrue(AccessibilityConsent.version(33) > 2)
        assertTrue(AccessibilityConsent.version(34) > AccessibilityConsent.version(33))
    }
}
