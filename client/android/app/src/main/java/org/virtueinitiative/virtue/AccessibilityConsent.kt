package org.virtueinitiative.virtue

import android.content.Context
import android.os.Build

/**
 * Whether the user agreed to the Accessibility disclosure that
 * [AccessibilitySetupGuide] shows before its setup steps.
 *
 * Virtue isn't an accessibility tool, so Google Play requires an in-app
 * disclosure of what the Accessibility API is used for, and an affirmative
 * choice, before the app sends the user to turn its service on. Raise
 * the version when the disclosure changes enough that users should see it again.
 */
object AccessibilityConsent {
    private const val PREFS = "accessibility_consent"
    private const val KEY_VERSION = "accepted_version"

    /**
     * Android 14 and later has one number more, because its text also covers the
     * check for apps that block screenshots (CLIENT-041). So an upgrade to
     * Android 14 shows the disclosure again. 3 and 4 named the types of data
     * collected; 1 and 2 did not.
     */
    internal fun version(sdk: Int): Int =
        if (sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) 4 else 3

    /**
     * Set when the user taps "No thanks"; cleared when they review it again and
     * when the app starts anew, so the disclosure is offered again then.
     */
    @Volatile
    var declined = false

    fun isGiven(context: Context): Boolean = prefs(context).getInt(KEY_VERSION, 0) >= version(Build.VERSION.SDK_INT)

    fun give(context: Context) {
        declined = false
        prefs(context).edit().putInt(KEY_VERSION, version(Build.VERSION.SDK_INT)).apply()
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
