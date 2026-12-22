package org.virtueinitiative.virtue

import org.json.JSONObject

/** CORE-036's answer to StartLink. `deviceCode` is a secret: it is never logged, shown or put in a URL. */
class PendingLink(
    val deviceCode: String,
    val userCode: String,
    val linkUrl: String,
    val signupUrl: String,
    val enterUrl: String,
    val expiresAtMs: Long,
    val pollIntervalSeconds: Long,
) {
    /** The poll delay, never shorter than a second. */
    val pollIntervalMs: Long get() = maxOf(1L, pollIntervalSeconds) * 1000

    override fun toString(): String = "PendingLink(userCode=$userCode)"

    companion object {
        /** Reads the `link` of a `LinkStarted` reply body, or null when it is not one. */
        fun fromReplyBody(body: JSONObject?): PendingLink? {
            val link = body?.optJSONObject("link") ?: return null
            return PendingLink(
                deviceCode = link.optString("device_code"),
                userCode = link.optString("user_code"),
                linkUrl = link.optString("link_url"),
                signupUrl = link.optString("signup_url"),
                enterUrl = link.optString("enter_url"),
                expiresAtMs = link.optLong("expires_at_ms"),
                pollIntervalSeconds = link.optLong("poll_interval_seconds", 3),
            )
        }
    }
}

/** What one FinishLink reply says, reduced to what the polling decision needs. */
sealed interface LinkAnswer {
    data object LoggedIn : LinkAnswer
    data class Failed(val code: String, val message: String) : LinkAnswer
}

/** What to do after an answer (CORE-036). */
sealed interface LinkStep {
    /** Not signed in yet, or an error that may pass: [problem] is its message, or null if the link only waits. */
    data class KeepWaiting(val problem: String?) : LinkStep

    /** The device is signed in. */
    data object SignedIn : LinkStep

    /** Stop asking and return to the signed-out view, with [message] below the buttons when it is not null. */
    data class End(val message: String?) : LinkStep
}

object DeviceLink {
    const val EXPIRED_MESSAGE = "The sign-in code expired. Start again."

    /** How long the app asks by itself, so that one left open does not keep calling the server. */
    const val AUTO_ASK_MS = 120_000L

    /**
     * CLIENT-004, CORE-036: the decision after each FinishLink. An answer of
     * `LoggedIn` always wins, even after Cancel, because the device is then
     * signed in and the app must show that. A cancelled wait ends quietly on
     * anything else. No other error ends the wait before the link expires.
     */
    fun nextStep(answer: LinkAnswer, nowMs: Long, expiresAtMs: Long, cancelled: Boolean): LinkStep =
        when {
            answer is LinkAnswer.LoggedIn -> LinkStep.SignedIn
            cancelled -> LinkStep.End(null)
            answer is LinkAnswer.Failed && answer.code == "link_pending" -> LinkStep.KeepWaiting(null)
            answer is LinkAnswer.Failed && answer.code == "link_expired" -> LinkStep.End(answer.message)
            nowMs >= expiresAtMs -> LinkStep.End(EXPIRED_MESSAGE)
            answer is LinkAnswer.Failed -> LinkStep.KeepWaiting(answer.message)
            else -> error("unreachable")
        }

    /** The answer a core reply to FinishLink gives, or a failure for a reply that is not one. */
    fun answerOf(reply: CoreReply): LinkAnswer = when {
        reply.kind == "LoggedIn" -> LinkAnswer.LoggedIn
        reply.kind == "Error" ->
            LinkAnswer.Failed(reply.body?.optString("code").orEmpty(), reply.errorMessage ?: CoreReply.FAILED_MESSAGE)
        else -> LinkAnswer.Failed("failed", CoreReply.FAILED_MESSAGE)
    }

    /** "https://app.example.org/link" as "app.example.org/link", for the sentence that sends the user to it. */
    fun withoutScheme(url: String): String = url.substringAfter("://")

    /**
     * The code as a screen reader should say it: each letter on its own, with a
     * pause between the groups, so "WDJB-MJHT" is not read as a word.
     */
    fun spokenCode(code: String): String =
        code.split('-').joinToString(", ") { group -> group.toList().joinToString(" ") }
}
