package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference

class VirtueAccessibilityService : AccessibilityService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var daemonJob: Job? = null

    /** Opens in [onDestroy], to end a wait in [capturePngInternal]. */
    private val destroyed = CountDownLatch(1)

    override fun onServiceConnected() {
        super.onServiceConnected()
        activeService = this
        Log.i(TAG, "Accessibility service connected")
        val initError = NativeBridge.ensureInitialized(this)
        if (initError != null) {
            Log.e(TAG, "Core init failed: $initError")
            return
        }
        val loggedIn = NativeBridge.isLoggedIn()
        // A signed-in user who never saw the notification gets it now
        // (CLIENT-030).
        if (loggedIn) ScreenshotService.start(this)
        DisclosureNotice.postIfDue(this, signedIn = loggedIn)

        // The daemon loop must be running before login can succeed: a login request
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
        val status = NativeBridge.status()
        if (status.isNull("last_loop_at_ms")) null else status.getLong("last_loop_at_ms")
    }.getOrNull()

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // We only need the accessibility permission for takeScreenshot(); no event processing needed.
    }

    override fun onInterrupt() {
        Log.i(TAG, "Accessibility service interrupted")
    }

    override fun onDestroy() {
        // First, so a loop waiting to confirm a protected screen is free to
        // record the stop below and to exit (CLIENT-041).
        destroyed.countDown()
        val wasRunning = daemonJob?.isActive == true
        // Tell partners while the loop can still send it (CLIENT-030). Only
        // when the setting really is off: a rebind or a uiautomator dump also
        // destroys the service and must stay silent. Already paused, the core
        // keeps the pause and records nothing (CORE-033).
        if (wasRunning && NativeBridge.isLoggedIn() &&
            !MonitoringNotice.accessibilitySettingOn(applicationContext)
        ) {
            Log.i(TAG, "Accessibility turned off, recording a user stop")
            val t = Thread { runCatching { NativeBridge.noteUserStopFromDyingService("accessibility_off") } }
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

    /**
     * A PNG of the screen, null when that failed, [BROWSER_PROTECTED],
     * [OTHER_APP_PROTECTED] or [NOTHING_TO_CAPTURE].
     */
    private fun capturePngInternal(): ByteArray? = ProtectedScreen.confirmed(
        isBlocked = { it === BROWSER_PROTECTED || it === OTHER_APP_PROTECTED },
        nothing = NOTHING_TO_CAPTURE,
        wait = {
            ProtectedScreen.waitToConfirm(
                destroyed,
                screenOn = { getSystemService(PowerManager::class.java).isInteractive },
                lockScreenShowing = ::isLockScreenShowing,
            )
        },
        capture = ::captureOnce,
    )

    private fun isLockScreenShowing(): Boolean =
        getSystemService(KeyguardManager::class.java).isKeyguardLocked

    private fun captureOnce(): ByteArray? {
        var result: ByteArray? = null
        var mostlyBlack = false
        ProtectedScreen.retryTooSoon(pause = { Thread.sleep(TOO_SOON_PAUSE_MS) }) {
            takeScreenshotOfDisplay { png, black -> result = png; mostlyBlack = black }
        }
        if (result == null) return null
        // No log line says which app or what kind of app it was (CLIENT-041).
        return when (screenshotBlocker(mostlyBlack)) {
            ProtectedScreen.Blocker.BROWSER -> BROWSER_PROTECTED
            ProtectedScreen.Blocker.OTHER_APP -> OTHER_APP_PROTECTED
            null -> result
        }
    }

    /** Takes one screenshot of the main screen. Gives Android's error, or null. */
    private fun takeScreenshotOfDisplay(onPng: (png: ByteArray, mostlyBlack: Boolean) -> Unit): Int? {
        val error = AtomicReference<Int?>(null)
        val latch = CountDownLatch(1)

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
                                val mostlyBlack = ProtectedScreen.isMostlyBlack(
                                    bitmap.width, bitmap.height, bitmap::getPixel
                                )
                                val out = ByteArrayOutputStream()
                                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                                bitmap.recycle()
                                onPng(out.toByteArray(), mostlyBlack)
                            }
                        } finally {
                            latch.countDown()
                        }
                    }

                    override fun onFailure(errorCode: Int) {
                        Log.w(TAG, "takeScreenshot failed with code $errorCode")
                        error.set(errorCode)
                        latch.countDown()
                    }
                }
            )
        }

        latch.await(5, java.util.concurrent.TimeUnit.SECONDS)
        return error.get()
    }

    /** CLIENT-041. Any failure here means "nobody", so the picture is uploaded. */
    private fun screenshotBlocker(mostlyBlack: Boolean): ProtectedScreen.Blocker? = runCatching {
        ProtectedScreen.blocker(
            sdk = Build.VERSION.SDK_INT,
            disclosureAccepted = AccessibilityConsent.isGiven(this),
            lockScreenShowing = isLockScreenShowing(),
            mostlyBlack = mostlyBlack,
            windows = ::windowsOnScreen,
            isBrowser = { ProtectedScreen.isBrowser(it, ::linkHandlers) },
            isSecure = ::isSecureWindow,
        )
    }.onFailure { Log.w(TAG, "Protected screen check failed: ${it.javaClass.simpleName}") }.getOrNull()

    /**
     * The windows on the main screen. Only the root node says which app a
     * window belongs to, so that one node is fetched, without its children,
     * and nothing but its package name is read (CLIENT-041).
     */
    private fun windowsOnScreen(): List<ProtectedScreen.Window> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return emptyList()
        return windows.map { window ->
            val isApp = window.type == AccessibilityWindowInfo.TYPE_APPLICATION
            val packageName = if (isApp) rootPackageName(window) else null
            ProtectedScreen.Window(window.id, isApp, packageName)
        }
    }

    /** Fetches no other node: this flag alone names none to prefetch. */
    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun rootPackageName(window: AccessibilityWindowInfo): String? =
        window.getRoot(AccessibilityNodeInfo.FLAG_PREFETCH_UNINTERRUPTIBLE)?.packageName?.toString()

    /** The apps that open any link of [scheme], whichever one is the default. */
    private fun linkHandlers(scheme: String): Set<String> =
        packageManager.queryIntentActivities(
            Intent(Intent.ACTION_VIEW, Uri.fromParts(scheme, "", null))
                .addCategory(Intent.CATEGORY_BROWSABLE),
            PackageManager.MATCH_ALL,
        ).mapTo(mutableSetOf()) { it.activityInfo.packageName }

    /** Whether Android refuses a screenshot of the window for being secure. */
    private fun isSecureWindow(windowId: Int): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return false
        val error = AtomicReference<Int?>(null)
        val latch = CountDownLatch(1)
        takeScreenshotOfWindow(
            windowId,
            mainExecutor,
            object : TakeScreenshotCallback {
                override fun onSuccess(screenshot: ScreenshotResult) {
                    screenshot.hardwareBuffer.close()
                    latch.countDown()
                }

                override fun onFailure(errorCode: Int) {
                    error.set(errorCode)
                    latch.countDown()
                }
            }
        )
        latch.await(2, java.util.concurrent.TimeUnit.SECONDS)
        return error.get() == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW
    }

    companion object {
        private const val TAG = "VirtueA11y"
        private const val CAPTURE_STATUS_READY = 0
        private const val CAPTURE_STATUS_PERMISSION_MISSING = 1
        /** The first tick can wait on the network; refresh anyway after this. */
        private const val FIRST_TICK_WAIT_MS = 30_000L
        private const val FIRST_TICK_POLL_MS = 250L
        /** Longer than Android's limit between two screenshots (CLIENT-041). */
        private const val TOO_SOON_PAUSE_MS = 1_000L
        /**
         * What the core's hook reads as a screen that a browser or another app
         * blocked, and as nothing to capture (CLIENT-041). They match the constants of the same names in
         * `client/android/rust/src/lib.rs`.
         */
        private val BROWSER_PROTECTED = byteArrayOf(1)
        private val NOTHING_TO_CAPTURE = byteArrayOf(2)
        private val OTHER_APP_PROTECTED = byteArrayOf(3)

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
