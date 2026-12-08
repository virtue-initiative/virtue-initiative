package org.virtueinitiative.virtue

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RetiredUpdaterTest {
    @get:Rule
    val folder = TemporaryFolder()

    // CLIENT-037: the APK an older build downloaded is deleted, and nothing else is.
    @Test
    fun deletesOnlyTheDownloadedUpdate() {
        val updates = folder.newFolder("updates")
        File(updates, "update.apk").writeText("apk")
        File(updates, "update.apk.part").writeText("part")
        val other = folder.newFile("keep")

        RetiredUpdater.deleteDownload(folder.root)

        assertFalse(updates.exists())
        assertTrue(other.exists())
    }
}
