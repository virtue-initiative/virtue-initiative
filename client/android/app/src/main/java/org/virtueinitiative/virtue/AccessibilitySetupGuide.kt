package org.virtueinitiative.virtue

import android.content.Context
import android.content.pm.PackageInstaller
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.PowerManager
import android.view.Gravity
import android.text.SpannableStringBuilder
import android.util.TypedValue
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.text.HtmlCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.imageview.ShapeableImageView
import com.google.android.material.shape.ShapeAppearanceModel

/**
 * Step-by-step guide for turning on Virtue's accessibility service.
 *
 * The wording and screenshots follow the running Android version, since the
 * Settings screens differ between releases. On Android 13+ an app installed
 * from a downloaded APK is blocked from Accessibility access ("restricted
 * settings") until the user allows it from App info, so the guide adds those
 * steps when that block applies.
 */
object AccessibilitySetupGuide {
    enum class Action { REQUEST_PERMISSIONS, ACCESSIBILITY_SETTINGS, APP_INFO, APP_LIST }

    data class Step(
        val title: String,
        val body: CharSequence,
        @DrawableRes val images: List<Int> = emptyList(),
        val captions: List<String> = emptyList(),
        val action: Action? = null,
    )

    /**
     * Whether Android blocks Accessibility access until the user allows
     * restricted settings. That applies from Android 13 to apps installed from
     * a downloaded or local APK. Whether the user has since lifted the block
     * isn't readable by the app (the app-op behind it needs GET_APP_OPS_STATS),
     * so the guide keeps showing those steps until Accessibility is on.
     *
     * An in-app update, which builds up to 0.1.10 made, resets the install
     * source. Android 15+
     * lifts the block along with it, but Android 13 and 14 keep it, so there
     * the source first recorded by [recordInstallSource] counts too.
     */
    fun isRestricted(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
        if (isSideloadSource(currentInstallSource(context))) return true
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM &&
            isSideloadSource(installSourcePrefs(context).getInt(KEY_FIRST_SOURCE, -1))
    }

    /** Remembers the install source of the first launch, for [isRestricted]. */
    fun recordInstallSource(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val prefs = installSourcePrefs(context)
        if (prefs.contains(KEY_FIRST_SOURCE)) return
        val source = currentInstallSource(context) ?: return
        prefs.edit().putInt(KEY_FIRST_SOURCE, source).apply()
    }

    private const val KEY_FIRST_SOURCE = "first_package_source"

    private fun installSourcePrefs(context: Context) =
        context.getSharedPreferences("install_source", Context.MODE_PRIVATE)

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun currentInstallSource(context: Context): Int? = runCatching {
        context.packageManager.getInstallSourceInfo(context.packageName).packageSource
    }.getOrNull()

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun isSideloadSource(source: Int?) =
        source == PackageInstaller.PACKAGE_SOURCE_LOCAL_FILE ||
            source == PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE

    /**
     * The title, intro and every step on one page, for Home while Accessibility is off (CLIENT-030).
     * Until the user agrees to the disclosure ([AccessibilityConsent], CLIENT-037), the disclosure is
     * all it shows. [onConsentChanged] runs after the user agrees, declines or asks to see it again.
     */
    fun renderGuide(context: Context, container: LinearLayout, onAction: (Action) -> Unit, onConsentChanged: () -> Unit) {
        container.removeAllViews()
        if (!AccessibilityConsent.isGiven(context)) {
            renderDisclosure(context, container) {
                renderGuide(context, container, onAction, onConsentChanged)
                onConsentChanged()
            }
            return
        }
        container.addView(context.text(context.getString(R.string.a11y_guide_title), 26f, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        })
        container.addView(bodyText(context, context.getString(R.string.a11y_guide_intro)).apply {
            (layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(8)
        })
        if (isRestricted(context)) {
            container.addView(bodyText(context, context.getString(R.string.a11y_guide_restricted_note)).apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(8)
            })
        }
        val list = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = context.dp(20) }
        }
        container.addView(list)
        renderSteps(context, list, onAction, onConsentChanged)
    }

    /** Every step as a numbered card, for Setup Steps and the guide. Gated like [renderGuide]. */
    fun renderSteps(context: Context, container: LinearLayout, onAction: (Action) -> Unit, onConsentChanged: () -> Unit) {
        container.removeAllViews()
        if (!AccessibilityConsent.isGiven(context)) {
            renderDisclosure(context, container) {
                renderSteps(context, container, onAction, onConsentChanged)
                onConsentChanged()
            }
            return
        }
        val steps = steps(context)
        // A single step needs no number or heading of its own: the page title
        // already says what to do.
        if (steps.size == 1) {
            container.addView(stepContent(context, steps[0], onAction))
            return
        }
        steps.forEachIndexed { index, step ->
            container.addView(context.card().apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = if (index == 0) 0 else context.dp(12)
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    addView(numberBadge(context, index + 1))
                    addView(context.text(step.title, 18f, bold = true).apply {
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                        ViewCompat.setAccessibilityHeading(this, true)
                    })
                })
                addView(stepContent(context, step, onAction).topMargin(10))
            })
        }
    }

    // Google Play's prominent disclosure for the Accessibility API: shown in
    // normal use, on its own, saying what is accessed and how it is shared,
    // and ending in an explicit choice (CLIENT-037).
    private fun renderDisclosure(context: Context, container: LinearLayout, rerender: () -> Unit) {
        if (AccessibilityConsent.declined) {
            // With the service still on, screenshots go on as before.
            val body = if (VirtueAccessibilityService.isConnected()) {
                R.string.a11y_declined_body_on
            } else {
                R.string.a11y_declined_body
            }
            container.addView(bodyText(context, context.getString(body)))
            container.addView(context.filledButton(context.getString(R.string.a11y_declined_review)) {
                AccessibilityConsent.declined = false
                rerender()
            }.topMargin(16))
            return
        }

        container.addView(context.text(context.getString(R.string.a11y_disclosure_title), 26f, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        })
        // CLIENT-041: Android before 14 has no check of what is on the screen.
        val checksWindows = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
        listOfNotNull(
            R.string.a11y_disclosure_intro,
            R.string.a11y_disclosure_content,
            R.string.a11y_disclosure_windows.takeIf { checksWindows },
            R.string.a11y_disclosure_when,
            R.string.a11y_disclosure_shared,
            if (checksWindows) R.string.a11y_disclosure_alerts_windows else R.string.a11y_disclosure_alerts,
            R.string.a11y_disclosure_not_collected,
            R.string.a11y_disclosure_turn_off,
        ).forEach { res ->
            container.addView(bodyText(context, html(context.getString(res))).apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(12)
            })
        }
        container.addView(context.filledButton(context.getString(R.string.a11y_disclosure_agree)) {
            AccessibilityConsent.give(context)
            rerender()
        }.topMargin(20))
        container.addView(context.tonalButton(context.getString(R.string.a11y_disclosure_decline)) {
            AccessibilityConsent.declined = true
            rerender()
        }.topMargin(12))
    }

    /** The body, screenshot and button of one step. */
    private fun stepContent(context: Context, step: Step, onAction: (Action) -> Unit): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            )
            addView(bodyText(context, step.body))
            step.action?.let { action ->
                addView(context.filledButton(
                    context.getString(
                        when (action) {
                            Action.REQUEST_PERMISSIONS -> R.string.btn_request_permissions
                            Action.ACCESSIBILITY_SETTINGS -> R.string.btn_open_accessibility_settings
                            Action.APP_INFO -> R.string.btn_open_app_info
                            Action.APP_LIST -> R.string.btn_open_app_list
                        }
                    )
                ) { onAction(action) }.apply {
                    if (action == Action.REQUEST_PERMISSIONS && permissionsGranted(context)) {
                        text = context.getString(R.string.btn_permissions_allowed)
                        isEnabled = false
                    }
                }.topMargin(12))
            }
            if (step.images.size == 1) {
                addView(screenshot(context, step.images[0], step.title, 0).apply {
                    (layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(12)
                })
            } else if (step.images.size > 1) {
                // Several screenshots of one trip through Settings, each captioned
                // with what it shows.
                step.images.forEachIndexed { index, image ->
                    val caption = step.captions.getOrNull(index).orEmpty()
                    addView(context.text("${index + 1}. $caption", 14f, R.color.ink_3, bold = true).topMargin(16))
                    addView(screenshot(context, image, caption, context.dp(240)).apply {
                        (layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(6)
                    })
                }
            }
        }

    private fun screenshot(context: Context, image: Int, title: String, widthPx: Int) =
        ShapeableImageView(context).apply {
            setImageResource(image)
            adjustViewBounds = true
            scaleType = ImageView.ScaleType.FIT_CENTER
            if (widthPx == 0) maxHeight = context.dp(300)
            contentDescription = context.getString(R.string.a11y_screenshot_description, title)
            shapeAppearanceModel = ShapeAppearanceModel.builder()
                .setAllCornerSizes(context.dp(6).toFloat())
                .build()
            strokeColor = ColorStateList.valueOf(context.color(R.color.border))
            strokeWidth = context.dp(1).toFloat()
            val inset = context.dp(1) / 2
            setPadding(inset, inset, inset, inset)
            layoutParams = LinearLayout.LayoutParams(
                if (widthPx == 0) LinearLayout.LayoutParams.WRAP_CONTENT else widthPx,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }

    private fun numberBadge(context: Context, number: Int) = TextView(context).apply {
        text = number.toString()
        gravity = Gravity.CENTER
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(context.color(R.color.surface))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(context.color(R.color.virtue_forest))
        }
        layoutParams = LinearLayout.LayoutParams(context.dp(26), context.dp(26)).apply {
            marginEnd = context.dp(12)
        }
    }

    /** Whether both optional permissions the first step asks for are already granted. */
    fun permissionsGranted(context: Context): Boolean {
        val notifications = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val battery = context.getSystemService(PowerManager::class.java)
            .isIgnoringBatteryOptimizations(context.packageName)
        return notifications && battery
    }

    /** The guide's steps for this device's Android version (CLIENT-030). */
    fun steps(context: Context): List<Step> =
        listOf(
            Step(
                title = context.getString(R.string.a11y_step_permissions_title),
                body = context.getString(R.string.a11y_step_permissions_body),
                action = Action.REQUEST_PERMISSIONS,
            )
        ) + steps(context, isRestricted(context))

    private fun steps(context: Context, restricted: Boolean): List<Step> {
        val sdk = Build.VERSION.SDK_INT
        val serviceLabel = context.getString(R.string.accessibility_service_label)
        val section = context.getString(
            if (sdk >= Build.VERSION_CODES.S) R.string.a11y_section_downloaded_apps
            else R.string.a11y_section_downloaded_services
        )
        // Some phones name the section differently from Android 12 on.
        val sectionAside = if (sdk >= Build.VERSION_CODES.S) {
            context.getString(R.string.a11y_section_installed_apps_aside)
        } else {
            ""
        }
        val toggleLabel = if (sdk >= Build.VERSION_CODES.S) {
            context.getString(R.string.a11y_toggle_use_service_named, serviceLabel)
        } else {
            context.getString(R.string.a11y_toggle_use_service)
        }

        val allowBody = html(context.getString(R.string.a11y_step_allow_body))
        val backBody = html(context.getString(R.string.a11y_step_return_body))

        // Opening Settings, turning the service on and allowing it are one trip
        // out of the app and back, so they are one step with one button.
        if (!restricted) {
            return listOf(
                Step(
                    title = context.getString(R.string.a11y_step_toggle_title),
                    body = join(
                        html(context.getString(R.string.a11y_step_open_body, section, serviceLabel, sectionAside)),
                        html(context.getString(R.string.a11y_step_toggle_body, toggleLabel)),
                        allowBody,
                        backBody,
                    ),
                    images = listOf(listImage(), toggleImage(), allowImage()),
                    captions = listOf(
                        context.getString(R.string.a11y_step_open_title),
                        context.getString(R.string.a11y_step_toggle_title),
                        context.getString(R.string.a11y_step_allow_title),
                    ),
                    action = Action.ACCESSIBILITY_SETTINGS,
                ),
            )
        }

        val warningTitle = context.getString(
            if (sdk >= Build.VERSION_CODES.VANILLA_ICE_CREAM) R.string.a11y_warning_denied
            else R.string.a11y_warning_restricted
        )
        val warningButton = context.getString(
            if (sdk >= 36) R.string.a11y_warning_button_close else R.string.a11y_warning_button_ok
        )

        return listOf(
            Step(
                title = context.getString(R.string.a11y_step_open_title),
                body = html(context.getString(R.string.a11y_step_open_body_restricted, section, serviceLabel, sectionAside)),
                images = listOf(listImage()),
                action = Action.ACCESSIBILITY_SETTINGS,
            ),
            Step(
                title = context.getString(R.string.a11y_step_warning_title),
                body = html(context.getString(R.string.a11y_step_warning_body, warningTitle, warningButton)),
                images = listOf(warningImage()),
            ),
            // Android 13 only offers "Allow restricted settings" when App info
            // is reached from Settings' own app list, not when another app
            // opens it directly, so send the user to the list there.
            if (sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                Step(
                    title = context.getString(R.string.a11y_step_unlock_title),
                    body = html(context.getString(R.string.a11y_step_unlock_body)),
                    images = listOf(menuImage()),
                    action = Action.APP_INFO,
                )
            } else {
                Step(
                    title = context.getString(R.string.a11y_step_unlock_title),
                    body = html(context.getString(R.string.a11y_step_unlock_body_from_list)),
                    images = listOf(menuImage()),
                    action = Action.APP_LIST,
                )
            },
            Step(
                title = context.getString(R.string.a11y_step_toggle_title),
                body = join(
                    html(context.getString(R.string.a11y_step_toggle_body_restricted, serviceLabel, toggleLabel)),
                    allowBody,
                    backBody,
                ),
                images = listOf(toggleImage(), allowImage()),
                captions = listOf(
                    context.getString(R.string.a11y_step_toggle_title),
                    context.getString(R.string.a11y_step_allow_title),
                ),
                action = Action.ACCESSIBILITY_SETTINGS,
            ),
        )
    }

    // Screenshots are grouped by the Settings design they show: Android 11,
    // 12, 13–14, 15–16 and 17+.
    private fun listImage() = when {
        Build.VERSION.SDK_INT >= 37 -> R.drawable.a11y_list_v17
        Build.VERSION.SDK_INT >= 35 -> R.drawable.a11y_list_v15
        Build.VERSION.SDK_INT >= 33 -> R.drawable.a11y_list_v13
        Build.VERSION.SDK_INT >= 31 -> R.drawable.a11y_list_v12
        else -> R.drawable.a11y_list_v11
    }

    private fun warningImage() = when {
        Build.VERSION.SDK_INT >= 37 -> R.drawable.a11y_restricted_v17
        Build.VERSION.SDK_INT >= 36 -> R.drawable.a11y_restricted_v16
        Build.VERSION.SDK_INT >= 35 -> R.drawable.a11y_restricted_v15
        else -> R.drawable.a11y_restricted_v13
    }

    private fun menuImage() = when {
        Build.VERSION.SDK_INT >= 37 -> R.drawable.a11y_menu_v17
        Build.VERSION.SDK_INT >= 35 -> R.drawable.a11y_menu_v15
        else -> R.drawable.a11y_menu_v13
    }

    private fun toggleImage() = when {
        Build.VERSION.SDK_INT >= 37 -> R.drawable.a11y_toggle_v17
        Build.VERSION.SDK_INT >= 35 -> R.drawable.a11y_toggle_v15
        Build.VERSION.SDK_INT >= 33 -> R.drawable.a11y_toggle_v13
        Build.VERSION.SDK_INT >= 31 -> R.drawable.a11y_toggle_v12
        else -> R.drawable.a11y_toggle_v11
    }

    private fun allowImage() = when {
        Build.VERSION.SDK_INT >= 37 -> R.drawable.a11y_allow_v17
        Build.VERSION.SDK_INT >= 35 -> R.drawable.a11y_allow_v15
        Build.VERSION.SDK_INT >= 33 -> R.drawable.a11y_allow_v13
        Build.VERSION.SDK_INT >= 31 -> R.drawable.a11y_allow_v12
        else -> R.drawable.a11y_allow_v11
    }

    private fun bodyText(context: Context, text: CharSequence) = TextView(context).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        setLineSpacing(dp(context, 2).toFloat(), 1f)
        setTextColor(ContextCompat.getColor(context, R.color.ink_2))
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        )
    }

    private fun join(vararg parts: CharSequence): CharSequence =
        SpannableStringBuilder().apply {
            parts.forEachIndexed { index, part ->
                if (index > 0) append(" ")
                append(part)
            }
        }

    private fun html(source: String): CharSequence =
        HtmlCompat.fromHtml(source, HtmlCompat.FROM_HTML_MODE_LEGACY)

    private fun dp(context: Context, value: Int): Int =
        (value * context.resources.displayMetrics.density).toInt()
}
