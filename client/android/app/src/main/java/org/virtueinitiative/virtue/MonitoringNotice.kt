package org.virtueinitiative.virtue

import android.content.Context
import android.provider.Settings
import androidx.annotation.StringRes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/** What the persistent notification says (CLIENT-030). */
data class NoticeText(
    @StringRes val title: Int,
    @StringRes val text: Int,
    val opensAccessibilitySettings: Boolean,
)

object MonitoringNotice {
    /**
     * [disclosureAccepted] is [AccessibilityConsent]: without it, a tap opens the app, which shows
     * the disclosure first (CLIENT-037).
     */
    fun text(accessibilityConnected: Boolean, disclosureAccepted: Boolean, paused: Boolean = false): NoticeText =
        if (accessibilityConnected && paused) {
            NoticeText(R.string.notice_title, R.string.common_headline_paused, false)
        } else if (accessibilityConnected) {
            NoticeText(R.string.notice_title, R.string.common_headline_active, false)
        } else {
            NoticeText(R.string.common_headline_stopped, R.string.notice_stopped_text, disclosureAccepted)
        }

    /**
     * Whether to post the notification again. Android drops a notification
     * posted while notifications (or the channel) are off and does not bring
     * it back when they are allowed later. One the user dismissed while it
     * could be seen stays dismissed, so [postedWhileHidden] must be true.
     */
    fun needsRepost(postedWhileHidden: Boolean, shownNow: Boolean, showing: Boolean): Boolean =
        postedWhileHidden && shownNow && !showing

    /**
     * True when [enabledServices] (the colon-separated value of
     * `Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES`) lists [service]. Entries come in
     * both the short (`pkg/.Cls`) and full (`pkg/pkg.Cls`) forms.
     */
    fun isListed(enabledServices: String?, pkg: String, cls: String): Boolean =
        enabledServices.orEmpty().split(':').any { entry ->
            val parts = entry.trim().split('/')
            if (parts.size != 2) return@any false
            val name = if (parts[1].startsWith(".")) parts[0] + parts[1] else parts[1]
            parts[0] == pkg && name == cls
        }

    /** Whether the user really has Virtue Screen Monitor switched on in Android's settings. */
    fun accessibilitySettingOn(context: Context): Boolean {
        val enabled = Settings.Secure.getInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0) == 1
        if (!enabled) return false
        val list = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        return isListed(list, context.packageName, VirtueAccessibilityService::class.java.name)
    }
}

/** Test screenshot deadline (CLIENT-008). Returns null when [block] has not finished by [timeoutMs]. */
suspend fun <T> withDeadline(timeoutMs: Long, block: () -> T): T? {
    // The blocking call cannot be cancelled and must not be a child of the
    // caller's scope (the caller would wait for it), so it runs on its own
    // thread. A result arriving after the deadline is dropped.
    val result = CompletableDeferred<Result<T>>()
    Thread { result.complete(runCatching(block)) }
        .apply { isDaemon = true; name = "withDeadline" }
        .start()
    return withTimeoutOrNull(timeoutMs) { result.await() }?.getOrThrow()
}
