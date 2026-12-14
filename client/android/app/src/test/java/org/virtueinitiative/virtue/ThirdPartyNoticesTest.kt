package org.virtueinitiative.virtue

import java.io.File
import java.util.Properties
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// CLIENT-038: the notices the build packages into the app hold THIRD_PARTY_NOTICES.md,
// the Rust crates, the Android libraries with their license text, and the open
// source notices Google ships inside ML Kit, with a link to ML Kit's own terms.
class ThirdPartyNoticesTest {
    /** The asset as the build merged it into the app's assets. */
    private val notices: String by lazy {
        val config = Properties()
        javaClass.classLoader!!.getResourceAsStream("com/android/tools/test_config.properties")!!
            .use { config.load(it) }
        File(config.getProperty("android_merged_assets"), NOTICES_ASSET).readText()
    }

    private fun count(section: String): Int =
        Regex("""^${Regex.escape(section)} \((\d+)\)$""", RegexOption.MULTILINE)
            .find(notices)?.groupValues?.get(1)?.toInt() ?: 0

    private fun lists(item: String) =
        Regex("""^- ${Regex.escape(item)}\b""", RegexOption.MULTILINE).containsMatchIn(notices)

    @Test
    fun holdsTheProjectNoticesAndTheRustCrates() {
        // The script joins wrapped lines, so compare without line breaks.
        fun flat(text: String) = text.trim().replace(Regex("""\s+"""), " ")
        assertTrue(flat(notices).contains(flat(File("../../../THIRD_PARTY_NOTICES.md").readText())))
        assertTrue(count("Rust crates") > 100)
        assertTrue(lists("ring"))
    }

    @Test
    fun listsTheAndroidLibrariesWithTheirLicenseText() {
        assertTrue(count("Android libraries") > 20)
        listOf(
            "androidx.core:core",
            "androidx.appcompat:appcompat",
            "com.google.android.material:material",
            "org.jetbrains.kotlinx:kotlinx-coroutines-android",
            "org.jetbrains.kotlin:kotlin-stdlib",
        ).forEach { assertTrue(it, lists(it)) }
        assertTrue(Regex("""Apache License\s+Version 2.0, January 2004""").containsMatchIn(notices))
        // Only what ships: no test dependencies.
        assertFalse(lists("junit:junit"))
        assertFalse(lists("org.json:json"))
    }

    @Test
    fun linksTheMlKitTermsAndHoldsTheNoticesInsideMlKit() {
        assertTrue(lists("com.google.mlkit:text-recognition"))
        assertTrue(notices.contains("terms at https://developers.google.com/ml-kit/terms"))
        assertTrue(count("Open source software in ML Kit and Google Play services") > 50)
        listOf("Abseil", "TensorFlow", "Protocol Buffers").forEach { assertTrue(it, lists(it)) }
    }
}
