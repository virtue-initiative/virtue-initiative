package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class StatusTextTest {
    // CLIENT-006: the build label and the last-screenshot line on the home screen.
    // CLIENT-008: the test screenshot failure message.
    @Test
    fun saysExactlyThis() {
        val strings = stringResources()
        mapOf(
            "common_build_label" to "Build %1\$s",
            "sentence_active" to "Virtue is capturing your screen. Last screenshot at %1\$s.",
            "common_test_screenshot_failed" to "Test screenshot failed: %1\$s",
        ).forEach { (name, text) -> assertEquals(name, text, strings[name]) }
    }
}
