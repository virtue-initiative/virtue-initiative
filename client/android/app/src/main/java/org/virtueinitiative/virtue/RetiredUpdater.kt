package org.virtueinitiative.virtue

import android.app.NotificationManager
import android.content.Context
import androidx.work.WorkManager
import java.io.File

/**
 * Builds up to 0.1.10 updated themselves. This removes what that updater left
 * behind: its scheduled checks, the downloaded APK (over 100 MB), and its
 * notification and channel. The install that replaces such a build can't do it
 * itself, because the code that would have is gone (CLIENT-037).
 */
object RetiredUpdater {
    fun cleanUp(context: Context) {
        val work = WorkManager.getInstance(context)
        work.cancelUniqueWork("virtue-update-check")
        work.cancelUniqueWork("virtue-update-check-now")
        val notifications = context.getSystemService(NotificationManager::class.java)
        notifications.cancel(1002)
        notifications.deleteNotificationChannel("virtue_updates")
        context.deleteSharedPreferences("app_update")
        deleteDownload(context.noBackupFilesDir)
    }

    internal fun deleteDownload(noBackupDir: File) {
        File(noBackupDir, "updates").deleteRecursively()
    }
}
