package org.virtueinitiative.virtue.screen

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.Paint
import android.hardware.HardwareBuffer
import java.util.concurrent.Executor
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAccessibilityService
import org.robolectric.shadows.ShadowNativeBitmap

/**
 * Android refuses a screenshot taken too soon after the last one, which
 * Robolectric's own shadow does not.
 */
@Implements(AccessibilityService::class)
class RateLimitedScreenshots : ShadowAccessibilityService() {
    @Implementation
    override fun takeScreenshot(
        displayId: Int,
        executor: Executor,
        callback: AccessibilityService.TakeScreenshotCallback,
    ) {
        // Real time: the service waits out the limit with Thread.sleep, which
        // does not move Robolectric's clock.
        val now = System.nanoTime()
        val last = lastTaken
        if (last != null && now - last < MIN_INTERVAL_NANOS) {
            refused++
            executor.execute {
                callback.onFailure(AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT)
            }
            return
        }
        lastTaken = now
        super.takeScreenshot(displayId, executor, callback)
    }

    companion object {
        /** `ACCESSIBILITY_TAKE_SCREENSHOT_REQUEST_INTERVAL_TIMES_MS` in AOSP. */
        private const val MIN_INTERVAL_NANOS = 333_000_000L
        private var lastTaken: Long? = null

        @Volatile
        var refused = 0
    }
}

/** What is on the screen: red on the left, blue on the right. */
@Implements(value = Bitmap::class, callNativeMethodsByDefault = true)
class TwoColorScreen : ShadowNativeBitmap() {
    companion object {
        @JvmStatic
        @Implementation
        fun wrapHardwareBuffer(buffer: HardwareBuffer, colorSpace: ColorSpace?): Bitmap {
            val bitmap = Bitmap.createBitmap(200, 400, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            canvas.drawColor(Color.rgb(220, 20, 20))
            canvas.drawRect(100f, 0f, 200f, 400f, Paint().apply { color = Color.rgb(20, 20, 220) })
            return bitmap
        }
    }
}
