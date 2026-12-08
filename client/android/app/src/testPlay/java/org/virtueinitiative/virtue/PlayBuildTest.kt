package org.virtueinitiative.virtue

import java.io.File
import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayBuildTest {
    private fun mergedManifest(): String {
        val config = Properties()
        javaClass.classLoader!!.getResourceAsStream("com/android/tools/test_config.properties")!!
            .use { config.load(it) }
        return File(config.getProperty("android_merged_manifest")).readText()
    }

    // CLIENT-037: the Play build requests none of the permissions Play restricts.
    @Test
    fun requestsNoRestrictedPermission() {
        val manifest = mergedManifest()
        assertFalse(manifest.contains("REQUEST_INSTALL_PACKAGES"))
        assertFalse(manifest.contains("UPDATE_PACKAGES_WITHOUT_USER_ACTION"))
        assertFalse(manifest.contains("REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"))
        assertFalse(manifest.contains("UpdateInstallReceiver"))
    }

    // CLIENT-037: the Play build declares itself a monitoring tool.
    @Test
    fun declaresItselfAMonitoringTool() {
        assertTrue(
            Regex("""android:name="isMonitoringTool"\s+android:value="other"""")
                .containsMatchIn(mergedManifest())
        )
    }

    // CLIENT-037: the Play build opens the battery settings list rather than asking directly.
    @Test
    fun opensTheBatteryList() {
        assertEquals(
            "android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS",
            batteryExemptionAction(BuildConfig.PLAY_STORE),
        )
    }
}
