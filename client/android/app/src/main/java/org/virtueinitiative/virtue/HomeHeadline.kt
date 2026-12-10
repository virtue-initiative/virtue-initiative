package org.virtueinitiative.virtue

/**
 * The headline Home and Status Details follow, first match wins (CLIENT-006, CLIENT-030).
 * The core picks every row but Accessibility (CORE-010 `headline`).
 */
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
        /** [coreHeadline] is the status's `headline`: `signed_out`, `paused`, `needs_attention`, `active` or `waiting`. */
        fun of(accessibilityConnected: Boolean, coreHeadline: String, loopRunning: Boolean): HomeHeadline = when {
            !accessibilityConnected -> A11Y_OFF
            coreHeadline == "signed_out" -> SIGNED_OUT
            coreHeadline == "paused" -> PAUSED
            !loopRunning -> NOT_RUNNING
            coreHeadline == "needs_attention" -> NEEDS_ATTENTION
            coreHeadline == "active" -> ACTIVE
            else -> WAITING
        }
    }
}
