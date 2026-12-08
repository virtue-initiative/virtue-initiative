package org.virtueinitiative.virtue

import java.io.File
import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Test

class BuildRequirementsTest {
    // CLIENT-003: the APK's manifest, which Android checks before installing, requires Android 11.
    @Test
    fun requiresAndroid11ToInstall() {
        val config = Properties()
        javaClass.classLoader!!.getResourceAsStream("com/android/tools/test_config.properties")!!
            .use { config.load(it) }
        val manifest = File(config.getProperty("android_merged_manifest")).readText()
        val minSdk = Regex("""android:minSdkVersion="(\d+)"""").find(manifest)?.groupValues?.get(1)
        assertEquals("30", minSdk)
    }
}
