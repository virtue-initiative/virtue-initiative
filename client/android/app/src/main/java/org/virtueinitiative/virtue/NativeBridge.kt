package org.virtueinitiative.virtue

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONObject

/**
 * The app's way into the Rust core. Everything the app asks of the core goes
 * through [nativeRequest] as a CORE-030 request (CLIENT-015); the other native
 * functions only set the core up and start and stop its loop.
 */
object NativeBridge {
    init {
        System.loadLibrary("virtue_android")
    }

    @Volatile
    private var initialized = false

    private val initLock = Any()

    fun ensureInitialized(context: Context): String? {
        if (initialized) return null

        synchronized(initLock) {
            if (initialized) return null
            CoreReply.failedMessage = context.getString(R.string.common_something_went_wrong)
            val dataDir = context.filesDir.resolve("core-data")
            val details = androidPlatformDetails()

            // CLIENT-004: no wipe and retry; the core recovers unreadable state (CORE-017).
            val error = nativeInit(
                context.filesDir.resolve("core-config").absolutePath,
                dataDir.absolutePath,
                details
            )
            if (error == null) {
                initialized = true
            }
            return error
        }
    }

    /** Sends one request and returns the reply. Blocks, so call it off the main thread. */
    private fun request(request: String): CoreReply =
        runCatching { CoreReply.parse(nativeRequest(request)) }
            .getOrElse { unreadableReply(it) }

    /**
     * [request] for one the core's loop has to apply, so it starts the loop
     * first if it is not running. With Accessibility off there is no service to
     * run it, and this starts nothing. The start runs on the main thread, where
     * the service keeps its loop; the request waits in the core until the loop
     * takes it.
     */
    private fun requestFromLoop(request: String): CoreReply {
        Handler(Looper.getMainLooper()).post { VirtueAccessibilityService.startLoop() }
        return request(request)
    }

    internal fun unreadableReply(cause: Throwable): CoreReply {
        android.util.Log.w("NativeBridge", "could not read the core's reply", cause)
        return CoreReply.unreadable(cause)
    }

    /** The CORE-010 status, or an empty object when the core cannot answer. */
    fun status(): JSONObject = request(CoreRequest.STATUS).body?.optJSONObject("status") ?: JSONObject()

    fun isLoggedIn(): Boolean = status().optBoolean("is_authenticated", false)

    fun loginReply(email: String, password: String, deviceName: String, server: String?): CoreReply =
        requestFromLoop(CoreRequest.login(email, password, deviceName, server))

    /** Returns the error message, or null on success. */
    fun login(email: String, password: String, deviceName: String, server: String?): String? =
        loginReply(email, password, deviceName, server).errorMessage

    fun logout(): String? = requestFromLoop(CoreRequest.LOGOUT).errorMessage

    /** Records a user stop (CORE-011). Returns the error when it was not recorded. */
    fun noteUserStop(source: String): String? =
        requestFromLoop(CoreRequest.noteUserStop(source)).errorMessage

    /**
     * [noteUserStop] for the Accessibility service while it is being destroyed.
     * It never starts the loop: the note goes to the one still running.
     */
    fun noteUserStopFromDyingService(source: String): String? =
        request(CoreRequest.noteUserStop(source)).errorMessage

    /** Resumes paused monitoring (CORE-022). Returns the error when it failed. */
    fun noteUserStart(): String? = requestFromLoop(CoreRequest.NOTE_USER_START).errorMessage

    /** Whether the user paused monitoring (CORE-010 `monitoring_stopped`). */
    fun monitoringPaused(): Boolean = status().optBoolean("monitoring_stopped", false)

    /** Waits for the screenshot's batch; the reply is `Captured` with its message. */
    fun forceCapture(): CoreReply = requestFromLoop(CoreRequest.FORCE_CAPTURE)

    fun reportIssue(message: String, contactEmail: String, includeLogs: Boolean): String? =
        request(CoreRequest.reportIssue(message, contactEmail, includeLogs)).errorMessage

    /** [platformDetails] is what Report an Issue sends as the platform details (CORE-030). */
    private external fun nativeInit(
        configDir: String,
        dataDir: String,
        platformDetails: String
    ): String?
    external fun nativeRunDaemonLoop(): String?
    external fun nativeStopDaemon(): String?
    private external fun nativeRequest(request: String): String
}

/** "Manufacturer Model", or the model alone when it already names the maker (CLIENT-004). */
internal fun androidDeviceName(): String {
    val manufacturer = Build.MANUFACTURER.orEmpty()
    val model = Build.MODEL.orEmpty()
    return if (model.startsWith(manufacturer, ignoreCase = true)) model else "$manufacturer $model"
}

private fun androidPlatformDetails(): String =
    "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}); ${androidDeviceName()}"
