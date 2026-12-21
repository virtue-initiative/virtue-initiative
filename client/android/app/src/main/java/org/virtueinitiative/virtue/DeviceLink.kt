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
    /** Ask again after the poll interval. Nothing is failing. */
    data object KeepWaiting : LinkStep

    /** An error that may pass: ask again after the poll interval. */
    data object Retry : LinkStep

    /** Errors have gone on too long: show [message], and ask again only when the user does. */
    data class Pause(val message: String) : LinkStep

    /** The device is signed in. */
    data object SignedIn : LinkStep

    /** Stop asking and return to the signed-out view, with [message] below the buttons when it is not null. */
    data class End(val message: String?) : LinkStep
}

object DeviceLink {
    const val EXPIRED_MESSAGE = "The sign-in code expired. Start again."

    /** How long errors in a row are asked through before the app stops asking by itself. */
    private const val FAILING_LIMIT_MS = 120_000L

    /**
     * CLIENT-004, CORE-036: the decision after each FinishLink. An answer of
     * `LoggedIn` always wins, even after Cancel, because the device is then
     * signed in and the app must show that. A cancelled wait ends quietly on
     * anything else. `cannot_reach_server` is waited out until the link expires,
     * and other errors for two minutes from [failingSinceMs], when the errors in
     * a row began (null if the last answer was not one).
     */
    fun nextStep(
        answer: LinkAnswer, nowMs: Long, expiresAtMs: Long, failingSinceMs: Long?, cancelled: Boolean
    ): LinkStep =
        when {
            answer is LinkAnswer.LoggedIn -> LinkStep.SignedIn
            cancelled -> LinkStep.End(null)
            answer is LinkAnswer.Failed && answer.code == "link_pending" -> LinkStep.KeepWaiting
            answer is LinkAnswer.Failed && answer.code == "link_expired" -> LinkStep.End(answer.message)
            nowMs >= expiresAtMs -> LinkStep.End(EXPIRED_MESSAGE)
            answer is LinkAnswer.Failed && answer.code == "cannot_reach_server" -> LinkStep.KeepWaiting
            answer is LinkAnswer.Failed ->
                if (failingSinceMs != null && nowMs - failingSinceMs >= FAILING_LIMIT_MS) LinkStep.Pause(answer.message)
                else LinkStep.Retry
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
