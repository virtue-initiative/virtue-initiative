package org.virtueinitiative.virtue

import android.content.Context
import android.os.Build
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
            val dataDir = context.filesDir.resolve("core-data")
            val details = androidPlatformDetails()

            var error = nativeInit(
                context.filesDir.resolve("core-config").absolutePath,
                dataDir.absolutePath,
                details
            )
            if (error != null && error.contains("serialization error")) {
                // Corrupted state files — wipe and retry once
                android.util.Log.w("NativeBridge", "Init serialization error, wiping core-data: $error")
                dataDir.deleteRecursively()
                error = nativeInit(
                    context.filesDir.resolve("core-config").absolutePath,
                    dataDir.absolutePath,
                    details
                )
            }
            if (error == null) {
                initialized = true
            }
            return error
        }
    }

    /** Sends one request and returns the reply. Blocks, so call it off the main thread. */
    fun request(request: String): CoreReply =
        runCatching { CoreReply.parse(nativeRequest(request)) }
            .getOrElse { unreadableReply(it) }

    /**
     * CORE-032's `failed` sentence, for a reply the app cannot read (CLIENT-015). What went
     * wrong goes to the log and the details, not the screen.
     */
    const val FAILED_MESSAGE =
        "Something went wrong in Virtue. Try again, and report an issue if it keeps happening."

    internal fun unreadableReply(cause: Throwable): CoreReply {
        android.util.Log.w("NativeBridge", "could not read the core's reply", cause)
        return CoreReply(
            "Error",
            JSONObject()
                .put("code", "failed")
                .put("message", FAILED_MESSAGE)
                .put("details", cause.toString()),
        )
    }

    /** The CORE-010 status, or an empty object when the core cannot answer. */
    fun status(): JSONObject = request(CoreRequest.STATUS).body?.optJSONObject("status") ?: JSONObject()

    fun isLoggedIn(): Boolean = status().optBoolean("is_authenticated", false)

    fun loginReply(email: String, password: String, deviceName: String, server: String?): CoreReply =
        request(CoreRequest.login(email, password, deviceName, server))

    /** Returns the error message, or null on success. */
    fun login(email: String, password: String, deviceName: String, server: String?): String? =
        loginReply(email, password, deviceName, server).errorMessage

    fun logout(): String? = request(CoreRequest.LOGOUT).errorMessage

    fun noteUserStop(source: String): String? = request(CoreRequest.noteUserStop(source)).errorMessage

    /** Waits for the screenshot's batch; the reply is `Captured` with its message. */
    fun forceCapture(): CoreReply = request(CoreRequest.FORCE_CAPTURE)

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
