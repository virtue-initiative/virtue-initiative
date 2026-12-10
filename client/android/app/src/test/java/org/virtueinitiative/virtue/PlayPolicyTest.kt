package org.virtueinitiative.virtue

import java.io.File
import java.util.Properties
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayPolicyTest {
    private fun mergedManifest(): String {
        val config = Properties()
        javaClass.classLoader!!.getResourceAsStream("com/android/tools/test_config.properties")!!
            .use { config.load(it) }
        return File(config.getProperty("android_merged_manifest")).readText()
    }

    // CLIENT-037: the app requests neither update permission, and asks for the battery
    // exemption with Android's dialog.
    @Test
    fun requestsOnlyTheBatteryExemption() {
        val manifest = mergedManifest()
        assertFalse(manifest.contains("REQUEST_INSTALL_PACKAGES"))
        assertFalse(manifest.contains("UPDATE_PACKAGES_WITHOUT_USER_ACTION"))
        assertTrue(manifest.contains("android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"))
    }

    // CLIENT-037: the app declares itself a monitoring tool.
    @Test
    fun declaresItselfAMonitoringTool() {
        assertTrue(
            Regex("""android:name="isMonitoringTool"\s+android:value="other"""")
                .containsMatchIn(mergedManifest())
        )
    }
}
