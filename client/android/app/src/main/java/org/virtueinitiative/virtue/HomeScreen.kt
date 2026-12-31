package org.virtueinitiative.virtue

import org.json.JSONObject

/** The default server's web app. A self-hosted server names its own (CLIENT-034). */
internal const val DEFAULT_WEB_APP_URL = "https://app.virtueinitiative.org"

/** A page of the web app: the self-hosted server's own when the status names one (CLIENT-034). */
internal fun webAppUrl(status: JSONObject, path: String): String {
    val base = if (status.isNull("web_app_url")) "" else status.optString("web_app_url")
    return base.ifBlank { DEFAULT_WEB_APP_URL } + path
}

/**
 * Every value the home screen draws. A status refresh rebuilds the screen only
 * when this changes, so the sign-in form keeps focus and the keyboard while the
 * user types. The screen must draw from here, so that nothing it shows can go
 * stale. A value the current [focus] does not draw stays empty.
 */
internal data class HomeScreen(
    val focus: HomeFocus,
    val state: HomeHeadline,
    val permissionsGranted: Boolean,
    /** When the last screenshot was taken, as the active sentence words it. */
    val lastScreenshot: String?,
    val hasPartners: Boolean,
    val partnersUrl: String?,
    val announcement: Announcement?,
    /** The server the sign-in form starts from (CLIENT-034). */
    val rememberedServer: String?,
) {
    companion object {
        fun of(
            status: JSONObject,
            state: HomeHeadline,
            focus: HomeFocus,
            permissionsGranted: Boolean,
            formatClock: (Long) -> String,
        ): HomeScreen {
            val signedIn = status.takeIf { focus == HomeFocus.STATUS }
            return HomeScreen(
                focus = focus,
                state = state,
                permissionsGranted = permissionsGranted,
                lastScreenshot = signedIn?.takeIf { state == HomeHeadline.ACTIVE }
                    ?.let { formatClock(it.optLong("last_screenshot_at_ms", 0)) },
                hasPartners = signedIn != null && !signedIn.isNull("partner_count") &&
                    signedIn.optInt("partner_count", 0) > 0,
                partnersUrl = signedIn?.let { webAppUrl(it, "/partners") },
                announcement = signedIn?.let(Announcement::fromStatus),
                rememberedServer = status.takeIf { focus == HomeFocus.SIGN_IN }?.let(::rememberedServer),
            )
        }
    }
}
