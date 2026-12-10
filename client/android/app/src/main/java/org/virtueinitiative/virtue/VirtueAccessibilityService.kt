package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream

class VirtueAccessibilityService : AccessibilityService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var daemonJob: Job? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        activeService = this
        Log.i(TAG, "Accessibility service connected")
        val initError = NativeBridge.ensureInitialized(this)
        if (initError != null) {
            Log.e(TAG, "Core init failed: $initError")
            return
        }
        val loggedIn = NativeBridge.nativeIsLoggedIn()
        // A signed-in user who never saw the notification gets it now
        // (CLIENT-030).
        if (loggedIn) ScreenshotService.start(this)

        // The daemon loop must be running before login can succeed: nativeLogin()
        // sends a request over the daemon's mpsc channel and blocks for a reply
        // from the run_forever() loop thread, so it needs a loop thread already
        // running here — same as every other platform, which starts the loop
        // unconditionally at process startup regardless of login state. It
        // runs while paused too, so the pause itself is uploaded (CORE-033);
        // the core takes no screenshots then.
        val lastLoopAtMs = lastLoopAtMs()
        startDaemonLoop()
        // Back on: the notification stops saying Accessibility is off. Only
        // once the loop has applied the queued resume of an
        // `accessibility_off` stop, or it would still read paused (CLIENT-030).
        if (loggedIn) refreshNotificationAfterFirstTick(lastLoopAtMs)
    }

    /** Refreshes the notification once the loop has ticked past [before]. */
    private fun refreshNotificationAfterFirstTick(before: Long?) {
        scope.launch {
            val deadline = System.currentTimeMillis() + FIRST_TICK_WAIT_MS
            while (lastLoopAtMs() == before && System.currentTimeMillis() < deadline) {
                delay(FIRST_TICK_POLL_MS)
            }
            ScreenshotService.refreshNotification()
        }
    }

    private fun lastLoopAtMs(): Long? = runCatching {
        val status = org.json.JSONObject(NativeBridge.nativeGetStatusJson())
        if (status.isNull("last_loop_at_ms")) null else status.getLong("last_loop_at_ms")
    }.getOrNull()

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // We only need the accessibility permission for takeScreenshot(); no event processing needed.
    }

    override fun onInterrupt() {
        Log.i(TAG, "Accessibility service interrupted")
    }

    override fun onDestroy() {
        val wasRunning = daemonJob?.isActive == true
        // Tell partners while the loop can still send it (CLIENT-030). Only
        // when the setting really is off: a rebind or a uiautomator dump also
        // destroys the service and must stay silent. Already paused, the core
        // keeps the pause and records nothing (CORE-033).
        if (wasRunning && NativeBridge.nativeIsLoggedIn() &&
            !MonitoringNotice.accessibilitySettingOn(applicationContext)
        ) {
            Log.i(TAG, "Accessibility turned off, recording a user stop")
            val t = Thread { runCatching { NativeBridge.nativeNoteUserStop("accessibility_off") } }
            t.start()
            // Bounded: onDestroy runs on the main thread. The foreground
            // service keeps the process alive if the note needs longer.
            t.join(1000)
        }
        stopDaemonLoop()
        scope.cancel()
        activeService = null
        ScreenshotService.refreshNotification()
        super.onDestroy()
        Log.i(TAG, "Accessibility service destroyed")
    }

    fun startDaemonLoop() {
        if (daemonJob?.isActive == true) return

        daemonJob = scope.launch(Dispatchers.IO) {
            val error = NativeBridge.nativeRunDaemonLoop()
            if (error != null) {
                Log.e(TAG, "Native daemon exited with error: $error")
            }
        }
    }

    fun stopDaemonLoop() {
        runCatching { NativeBridge.nativeStopDaemon() }
            .exceptionOrNull()
            ?.let { err -> Log.w(TAG, "Failed to request daemon stop", err) }
        daemonJob?.cancel()
        daemonJob = null
    }

    private fun captureStatusInternal(): Int {
        // The service being connected and enabled IS the permission
        return CAPTURE_STATUS_READY
    }

    private fun capturePngInternal(): ByteArray? {
        var result: ByteArray? = null
        val latch = java.util.concurrent.CountDownLatch(1)

        // takeScreenshot must be called on the main thread handler
        Handler(Looper.getMainLooper()).post {
            takeScreenshot(
                android.view.Display.DEFAULT_DISPLAY,
                mainExecutor,
                object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        try {
                            val hwBitmap = Bitmap.wrapHardwareBuffer(
                                screenshot.hardwareBuffer,
                                screenshot.colorSpace
                            )
                            val bitmap = hwBitmap?.copy(Bitmap.Config.ARGB_8888, false)
                            hwBitmap?.recycle()
                            screenshot.hardwareBuffer.close()

                            if (bitmap != null) {
                                val out = ByteArrayOutputStream()
                                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                                bitmap.recycle()
                                result = out.toByteArray()
                            }
                        } finally {
                            latch.countDown()
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        Log.w(TAG, "takeScreenshot failed with code $errorCode")
                        latch.countDown()
                    }
                }
            )
        }

        latch.await(5, java.util.concurrent.TimeUnit.SECONDS)
        return result
    }

    companion object {
        private const val TAG = "VirtueA11y"
        private const val CAPTURE_STATUS_READY = 0
        private const val CAPTURE_STATUS_PERMISSION_MISSING = 1
        /** The first tick can wait on the network; refresh anyway after this. */
        private const val FIRST_TICK_WAIT_MS = 30_000L
        private const val FIRST_TICK_POLL_MS = 250L

        @Volatile
        private var activeService: VirtueAccessibilityService? = null

        /** Whether the daemon loop runs. It runs while paused too (CORE-033). */
        fun isLoopRunning(): Boolean = activeService?.daemonJob?.isActive == true
        fun isConnected(): Boolean = activeService != null

        /** Stops the loop, for sign-out (CLIENT-030). Not a pause. */
        fun stopLoop() {
            activeService?.stopDaemonLoop()
        }

        fun startLoop() {
            activeService?.startDaemonLoop()
        }

        @JvmStatic
        fun captureStatusForDaemon(): Int {
            val svc = activeService ?: return CAPTURE_STATUS_PERMISSION_MISSING
            return svc.captureStatusInternal()
        }

        @JvmStatic
        fun capturePngForDaemon(): ByteArray? {
            return activeService?.capturePngInternal()
        }
    }
}
