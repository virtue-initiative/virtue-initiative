package org.virtueinitiative.virtue

/** The one focus area Home shows (CLIENT-030). */
enum class HomeFocus {
    SETUP_GUIDE,
    ALLOW_NOTIFICATIONS,
    SIGN_IN,
    STATUS;

    companion object {
        /**
         * [disclosureDue] is a disclosure the user has neither accepted nor turned down since
         * the app started. The guide shows it in place of its steps (CLIENT-037).
         */
        fun of(
            accessibilityConnected: Boolean,
            disclosureDue: Boolean,
            signedIn: Boolean,
            notificationsEnabled: Boolean,
        ): HomeFocus = when {
            !accessibilityConnected || disclosureDue -> SETUP_GUIDE
            signedIn -> STATUS
            // Nobody signs in without the "Monitoring active" notification.
            !notificationsEnabled -> ALLOW_NOTIFICATIONS
            else -> SIGN_IN
        }
    }
}
