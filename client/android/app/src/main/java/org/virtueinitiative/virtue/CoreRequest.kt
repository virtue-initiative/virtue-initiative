package org.virtueinitiative.virtue

import org.json.JSONObject
import org.json.JSONTokener

/**
 * CORE-030 requests, as the JSON the core decodes: a bare name for a request
 * without fields, and `{"Name": {fields}}` otherwise.
 */
object CoreRequest {
    val STATUS: String = JSONObject.quote("Status")
    val LOGOUT: String = JSONObject.quote("Logout")
    val FORCE_CAPTURE: String = JSONObject.quote("ForceCapture")

    /** A null or blank [server] means the default server; the core reads a blank one so (CORE-008). */
    fun login(email: String, password: String, deviceName: String, server: String?): String =
        named(
            "Login",
            JSONObject()
                .put("email", email)
                .put("password", password)
                .put("device_name", deviceName)
                .apply { if (server != null) put("server", server) }
        )

    fun noteUserStop(source: String): String = named("NoteUserStop", JSONObject().put("source", source))

    /** A blank [contactEmail] is left out. */
    fun reportIssue(message: String, contactEmail: String, includeLogs: Boolean): String =
        named(
            "ReportIssue",
            JSONObject()
                .put("message", message)
                .put("include_logs", includeLogs)
                .apply { if (contactEmail.isNotBlank()) put("contact_email", contactEmail.trim()) }
        )

    private fun named(name: String, fields: JSONObject): String = JSONObject().put(name, fields).toString()
}

/** A CORE-030 reply: its kind (`Ack`, `Status`, `Error`, ...) and its fields, if any. */
class CoreReply(val kind: String, val body: JSONObject?) {
    /** The message of an `Error` reply, or null for any other. */
    val errorMessage: String?
        get() = if (kind == "Error") body?.optString("message").orEmpty().ifBlank { FAILED_MESSAGE } else null

    /**
     * Whether this is an `Error` caused by unreadable state files. The developer text
     * (`details`) carries the cause now, not the message (CORE-032). Only a local
     * `failed` error counts: a server's error never has that code, so text the server
     * put in its details cannot make the app wipe core-data.
     */
    val isUnreadableState: Boolean
        get() = kind == "Error" &&
            body?.optString("code") == "failed" &&
            listOf("message", "details").any { body?.optString(it).orEmpty().contains("serialization error") }

    companion object {
        /** CORE-032's `failed` sentence, for an error reply with no message (CLIENT-015). */
        const val FAILED_MESSAGE =
            "Something went wrong in Virtue. Try again, and report an issue if it keeps happening."

        fun parse(json: String): CoreReply =
            when (val value = JSONTokener(json).nextValue()) {
                is String -> CoreReply(value, null)
                is JSONObject -> value.keys().next().let { kind -> CoreReply(kind, value.optJSONObject(kind)) }
                else -> error("not a reply: $json")
            }

        /**
         * A reply the app cannot read, as CLIENT-015 says: `failed` with CORE-032's sentence.
         * What went wrong is in the details, not on the screen.
         */
        fun unreadable(cause: Throwable): CoreReply =
            CoreReply(
                "Error",
                JSONObject()
                    .put("code", "failed")
                    .put("message", FAILED_MESSAGE)
                    .put("details", cause.toString()),
            )

        fun error(message: String): CoreReply =
            CoreReply("Error", JSONObject().put("code", "failed").put("message", message))
    }
}
