package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import android.os.Build
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Whether an app blocked the screenshot just taken, and whether that app is a
 * web browser (CLIENT-041). Android leaves a `FLAG_SECURE` window black in a
 * screenshot of the whole screen and calls it a success, but it refuses a
 * screenshot of that window alone, so the app asks about each window.
 */
object ProtectedScreen {
    enum class Blocker { BROWSER, OTHER_APP }

    /** What the check knows of a window. Nothing else is read from it. */
    data class Window(val id: Int, val isApp: Boolean, val packageName: String?)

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

    /**
     * Runs [take], which gives Android's error or null, and once more after
     * [pause] if Android says it came too soon after the last screenshot. The
     * wait above holds up the next capture, which then follows at once.
     */
    fun retryTooSoon(pause: () -> Unit, take: () -> Int?) {
        if (take() == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
            pause()
            take()
        }
    }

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
     * Who blocked the screenshot, or null when nobody did or nobody can tell.
     * A browser counts in any size. Another app counts only when it left the
     * picture [mostlyBlack], so that a small window of one can't hide the rest
     * of the screen. [windows] is not asked when the answer can't matter, and
     * [isSecure] at most once for each window, as Android limits how often.
     */
    fun blocker(
        sdk: Int,
        disclosureAccepted: Boolean,
        lockScreenShowing: Boolean,
        mostlyBlack: Boolean,
        windows: () -> List<Window>,
        isBrowser: (packageName: String) -> Boolean,
        isSecure: (windowId: Int) -> Boolean,
    ): Blocker? {
        if (sdk < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
        if (!disclosureAccepted || lockScreenShowing) return null
        val (browsers, others) = windows().partition {
            it.isApp && it.packageName != null && isBrowser(it.packageName)
        }
        return when {
            browsers.any { isSecure(it.id) } -> Blocker.BROWSER
            mostlyBlack && others.any { isSecure(it.id) } -> Blocker.OTHER_APP
            else -> null
        }
    }

    /**
     * A web browser handles every http and every https link. A link without a
     * host matches only apps that don't limit themselves to their own site,
     * which is how Android itself tells browsers apart. [handlers] gives the
     * packages that open such a link.
     */
    fun isBrowser(packageName: String, handlers: (scheme: String) -> Set<String>): Boolean =
        listOf("http", "https").all { packageName in handlers(it) }
}
