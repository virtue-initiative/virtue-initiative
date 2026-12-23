package org.virtueinitiative.virtue

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat

/**
 * The one notification about a new Accessibility disclosure (CLIENT-037). An
 * update leaves the service on, so a user who doesn't open the app would never
 * see what the update asks for.
 */
object DisclosureNotice {
    private const val TAG = "DisclosureNotice"
    private const val PREFS = "disclosure_notice"
    private const val KEY_VERSION = "handled_version"
    /** Not 1002, which [RetiredUpdater] cancels at every start. */
    private const val NOTIFICATION_ID = 1003

    /** [handledVersion] is the last disclosure that was posted about or answered. */
    internal fun isDue(
        sdk: Int,
        signedIn: Boolean,
        disclosureAccepted: Boolean,
        handledVersion: Int,
        canShow: Boolean,
    ): Boolean =
        sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            signedIn &&
            !disclosureAccepted &&
            handledVersion < AccessibilityConsent.version(sdk) &&
            canShow

    /** For the Accessibility service connecting. A failure must not stop the service. */
    fun postIfDue(context: Context, signedIn: Boolean) {
        runCatching {
            val due = isDue(
                sdk = Build.VERSION.SDK_INT,
                signedIn = signedIn,
                disclosureAccepted = AccessibilityConsent.isGiven(context),
                handledVersion = prefs(context).getInt(KEY_VERSION, 0),
                canShow = ScreenshotService.notificationsShown(context),
            )
            if (!due) return
            ScreenshotService.createNotificationChannel(context)
            manager(context).notify(NOTIFICATION_ID, build(context))
            markHandled(context)
        }.onFailure { Log.w(TAG, "Could not post the disclosure notification", it) }
    }

    /** The user answered the disclosure, so nothing is left to tell them. */
    fun onAnswered(context: Context) {
        markHandled(context)
        remove(context)
    }

    fun remove(context: Context) = manager(context).cancel(NOTIFICATION_ID)

    private fun markHandled(context: Context) {
        prefs(context).edit()
            .putInt(KEY_VERSION, AccessibilityConsent.version(Build.VERSION.SDK_INT)).apply()
    }

    private fun build(context: Context): Notification {
        // Home shows the disclosure before anything else (CLIENT-037).
        val tap = PendingIntent.getActivity(
            context,
            1997,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val text = context.getString(R.string.disclosure_notice_text)
        return NotificationCompat.Builder(context, ScreenshotService.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_virtue)
            .setContentTitle(context.getString(R.string.disclosure_notice_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(tap)
            .setAutoCancel(true)
            // Otherwise Android groups it with the permanent monitoring
            // notification, and the user can't swipe it away.
            .setGroup(PREFS)
            .build()
    }

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
