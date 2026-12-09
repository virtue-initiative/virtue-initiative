package org.virtueinitiative.virtue

import android.content.Context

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

            var error = nativeInit(
                context.filesDir.resolve("core-config").absolutePath,
                dataDir.absolutePath
            )
            if (error != null && error.contains("serialization error")) {
                // Corrupted state files — wipe and retry once
                android.util.Log.w("NativeBridge", "Init serialization error, wiping core-data: $error")
                dataDir.deleteRecursively()
                error = nativeInit(
                    context.filesDir.resolve("core-config").absolutePath,
                    dataDir.absolutePath
                )
            }
            if (error == null) {
                initialized = true
            }
            return error
        }
    }

    external fun nativeInit(
        configDir: String,
        dataDir: String
    ): String?
    /** [server] is a self-hosted server address, or empty for the default server (CLIENT-034). */
    external fun nativeLogin(
        email: String,
        password: String,
        deviceName: String,
        server: String
    ): String?
    external fun nativeLogout(): String?
    external fun nativeIsLoggedIn(): Boolean
    external fun nativeGetDeviceId(): String?
    external fun nativeRunDaemonLoop(): String?
    external fun nativeStopDaemon(): String?
    /** JSON: `{"outcome": …, "message": …}`, or `{"error": …}` on failure. */
    external fun nativeForceCapture(): String
    /** Records a user stop (CORE-011). Returns the error when it was not recorded. */
    external fun nativeNoteUserStop(source: String): String?
    /** Resumes paused monitoring (CORE-022). Returns the error when it failed. */
    external fun nativeNoteUserStart(): String?

    /** Whether the user paused monitoring (CORE-010 `monitoring_stopped`). */
    fun monitoringPaused(): Boolean =
        runCatching { org.json.JSONObject(nativeGetStatusJson()).optBoolean("monitoring_stopped", false) }
            .getOrDefault(false)
    external fun nativeGetStatusJson(): String
    external fun nativeReportIssue(
        message: String,
        contactEmail: String,
        includeLogs: Boolean,
        platformDetails: String
    ): String?
}
