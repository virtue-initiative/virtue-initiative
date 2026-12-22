package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import android.os.Build
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Whether an app blocked the screenshot just taken (CLIENT-041). Android draws
 * a `FLAG_SECURE` window as black in a screenshot of the whole screen and
 * calls it a success, so the app has to work it out.
 */
object ProtectedScreen {
    /**
     * `AccessibilityWindowInfo.ACTIVE_WINDOW_ID`, which Android hides. The
     * documented way to a window's id needs `canRetrieveWindowContent`, which
     * would let Virtue read the screen (CLIENT-037). If Android ever refuses
     * this id, the answer is no longer "secure window" and the picture is
     * uploaded as before.
     */
    const val ACTIVE_WINDOW_ID = Int.MAX_VALUE

    private const val MIN_BLACK_SHARE = 0.6
    private const val SAMPLE_STEP = 8
    private const val RGB = 0xFFFFFF

    /**
     * Long enough for most uses of Android's own PIN prompt, which is a
     * protected window too, and short enough that a test screenshot still
     * answers in time (CLIENT-008).
     */
    const val CONFIRM_AFTER_MS = 8_000L

    /**
     * Runs [capture], and when it finds a blocked screenshot runs it once more
     * after [wait]. The second answer is the one that counts. When [wait] says
     * no second screenshot may be taken, the answer is [nothing].
     */
    fun <T> confirmed(
        isBlocked: (T) -> Boolean,
        nothing: T,
        wait: () -> Boolean,
        capture: () -> T,
    ): T {
        val first = capture()
        if (!isBlocked(first)) return first
        return if (wait()) capture() else nothing
    }

    /**
     * Waits until the second screenshot is due and says whether it may be
     * taken. Not once [destroyed] opens, which also ends the wait at once so
     * the old daemon loop can exit, and not with the screen off or the lock
     * screen showing, which would upload a picture of the lock screen.
     */
    fun waitToConfirm(
        destroyed: CountDownLatch,
        screenOn: () -> Boolean,
        lockScreenShowing: () -> Boolean,
        waitMs: Long = CONFIRM_AFTER_MS,
    ): Boolean =
        !destroyed.await(waitMs, TimeUnit.MILLISECONDS) && screenOn() && !lockScreenShowing()

    /** At least 60% of the pixels, sampled on a grid, are exactly black. */
    fun isMostlyBlack(width: Int, height: Int, pixel: (x: Int, y: Int) -> Int): Boolean {
        var black = 0
        var total = 0
        for (y in 0 until height step SAMPLE_STEP) {
            for (x in 0 until width step SAMPLE_STEP) {
                total++
                if (pixel(x, y) and RGB == 0) black++
            }
        }
        return total > 0 && black >= total * MIN_BLACK_SHARE
    }

    /**
     * [activeWindowError] is the error Android gives for a screenshot of the
     * active window, or null when it gives none or can't be asked. It is asked
     * only when everything else holds.
     */
    fun blockedScreenshot(
        sdk: Int,
        mostlyBlack: Boolean,
        lockScreenShowing: Boolean,
        activeWindowError: () -> Int?,
    ): Boolean =
        sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            mostlyBlack &&
            !lockScreenShowing &&
            activeWindowError() == AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW
}
