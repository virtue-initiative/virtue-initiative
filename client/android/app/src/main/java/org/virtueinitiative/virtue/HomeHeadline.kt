package org.virtueinitiative.virtue

/** The headline Home and Status Details follow, first match wins (CLIENT-006, CLIENT-030). */
enum class HomeHeadline {
    A11Y_OFF,
    SIGNED_OUT,
    PAUSED,
    NEEDS_ATTENTION,
    ACTIVE,
    WAITING,

    /** Signed in and not paused, but the loop is not running. Reads as waiting. */
    NOT_RUNNING;

    companion object {
        fun of(
            accessibilityConnected: Boolean,
            signedIn: Boolean,
            paused: Boolean,
            loopEnabled: Boolean,
            captureFailing: Boolean,
            hasScreenshot: Boolean,
        ): HomeHeadline = when {
            !accessibilityConnected -> A11Y_OFF
            !signedIn -> SIGNED_OUT
            paused -> PAUSED
            !loopEnabled -> NOT_RUNNING
            captureFailing -> NEEDS_ATTENTION
            hasScreenshot -> ACTIVE
            else -> WAITING
        }
    }
}
