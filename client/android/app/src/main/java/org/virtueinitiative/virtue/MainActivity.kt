package org.virtueinitiative.virtue

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.text.SpannableString
import android.text.Spannable
import android.text.format.DateUtils
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.NotificationManagerCompat
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import com.google.android.material.checkbox.MaterialCheckBox
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.virtueinitiative.virtue.databinding.ActivityMainBinding
import java.text.DateFormat
import java.util.Date

/**
 * What must outlive the activity. A rotation recreates it while a native call
 * keeps running, so the guards against a second call and that call's outcome
 * live here (CLIENT-030). So does the pending sign-in link (CLIENT-004): it
 * holds the device_code, which must not go in the saved instance state or on
 * disk.
 */
private object Session {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    var activity: MainActivity? = null

    var loginError: String? = null

    /** A StartLink request is out, before the link exists. */
    var startingLink = false

    /** The sign-in the user is finishing in the browser, or null (CLIENT-004). */
    var attempt: LinkAttempt? = null

    /** How many sign-ins have gone through, so a start in flight can tell that one did meanwhile. */
    var signIns = 0

    /** Shown in the waiting view when nothing could open the page. */
    var linkNotice: String? = null

    /** Wakes the poll loop so it asks at once, when the user comes back to the app. */
    val pollNow = Channel<Unit>(Channel.CONFLATED)
    var capturing = false
    var detailsMessage: String? = null
    var sendingReport = false
    var reportError: String? = null
}

/** One sign-in in progress. [cancelled] is set by Cancel, which cannot stop a request already in flight. */
private class LinkAttempt(
    val link: PendingLink,
    val deviceName: String,
    val server: String?,
    /** The page opened first, which "Open browser again" opens again. */
    val openedUrl: String,
) {
    @Volatile var cancelled = false

    /** What the last check found, shown under the code (CLIENT-004). */
    var note: String? = null

    /** Errors went on too long, so only the user's own checks ask (CORE-036). */
    var paused = false

    /** The user asked with "Check if approved" and has had no answer yet. */
    var checkedByUser = false
}

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding

    private enum class Screen { HOME, SETUP_STEPS, STATUS_DETAILS, MONITORS, REPORT, LICENSES }

    private var screen = Screen.HOME
    private var lastHomeKey: String? = null
    private var advancedOpen = false

    // Sign-in form state. The form is rebuilt when Home refreshes, so what the
    // user typed lives here rather than in the views.
    private var deviceDraft = ""
    // CLIENT-034: the "Custom server URL" box and the Advanced section holding
    // it. A null draft means the form starts from the last sign-in.
    private var serverDraft: String? = null
    private var signInAdvancedOpen = false
    private var loginErrorView: TextView? = null
    private var signInButtons: List<com.google.android.material.button.MaterialButton> = emptyList()

    // Report an Issue form state. A null email means the form was not touched
    // yet, so it starts from the account's email.
    private var reportMessageDraft = ""
    private var reportEmailDraft: String? = null
    private var reportLogsDraft = true

    // Transient line in Status Details > Advanced (test screenshot, log file).
    private var detailsMessageView: TextView? = null
    private var testButton: com.google.android.material.button.MaterialButton? = null

    private lateinit var brandView: View
    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = showScreen(Screen.HOME)
    }

    // The battery question follows the notification one, so the two system
    // prompts never stack.
    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { if (askBatteryNext) requestBatteryExemption() }
    private var askBatteryNext = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Session.activity = this
        savedInstanceState?.let(::restoreState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        applyWindowInsets()
        onBackPressedDispatcher.addCallback(this, backCallback)
        brandView = buildBrandView()
        binding.toolbar.addView(brandView)
        binding.toolbar.setOnMenuItemClickListener(::onMenuItem)

        val initError = NativeBridge.ensureInitialized(this)
        if (initError != null) {
            Session.loginError = getString(R.string.msg_core_init_failed, initError)
        }

        KeepAliveWorker.schedule(this)
        showScreen(screen)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_SCREEN, screen.name)
        outState.putBoolean(KEY_ADVANCED_OPEN, advancedOpen)
        outState.putBoolean(KEY_SIGN_IN_ADVANCED_OPEN, signInAdvancedOpen)
        outState.putString(KEY_DEVICE, deviceDraft)
        outState.putString(KEY_SERVER, serverDraft)
        outState.putString(KEY_REPORT_MESSAGE, reportMessageDraft)
        outState.putString(KEY_REPORT_EMAIL, reportEmailDraft)
        outState.putBoolean(KEY_REPORT_LOGS, reportLogsDraft)
    }

    private fun restoreState(saved: Bundle) {
        screen = saved.getString(KEY_SCREEN)?.let { name -> Screen.entries.find { it.name == name } } ?: Screen.HOME
        advancedOpen = saved.getBoolean(KEY_ADVANCED_OPEN)
        signInAdvancedOpen = saved.getBoolean(KEY_SIGN_IN_ADVANCED_OPEN)
        deviceDraft = saved.getString(KEY_DEVICE).orEmpty()
        serverDraft = saved.getString(KEY_SERVER)
        reportMessageDraft = saved.getString(KEY_REPORT_MESSAGE).orEmpty()
        reportEmailDraft = saved.getString(KEY_REPORT_EMAIL)
        reportLogsDraft = saved.getBoolean(KEY_REPORT_LOGS, true)
    }

    override fun onDestroy() {
        super.onDestroy()
        if (Session.activity === this) Session.activity = null
    }

    // Home follows the monitoring state while it is on screen, so "Waiting for
    // first capture" turns into "Monitoring active" without leaving the app.
    // Status Details polls too, so its relative ages (CLIENT-007) keep counting.
    private val homePoll = object : Runnable {
        override fun run() {
            // Status Details also picks up the test screenshot button following Accessibility (CLIENT-008).
            if (screen == Screen.HOME || screen == Screen.STATUS_DETAILS) refreshUi()
            binding.root.postDelayed(this, 3000)
        }
    }

    override fun onStart() {
        super.onStart()
        // The instance on screen is the one results must reach. Another
        // instance being created and destroyed meanwhile would otherwise
        // leave Session.activity null here, and a sign-in or test screenshot
        // would finish into nothing (#874).
        Session.activity = this
        binding.root.postDelayed(homePoll, 3000)
    }

    override fun onStop() {
        super.onStop()
        binding.root.removeCallbacks(homePoll)
    }

    override fun onResume() {
        super.onResume()
        // The user may be back from allowing notifications, and the service
        // may have stopped meanwhile. A start from the front is allowed, and
        // the service posts the notification again if Android dropped it (CLIENT-030).
        if (signedIn(statusJson())) ScreenshotService.start(this)
        // CLIENT-004: the user may be back from approving the sign-in.
        Session.pollNow.trySend(Unit)
        refreshUi()
        // Re-check after short delay in case the accessibility service just connected
        binding.root.postDelayed({ refreshUi() }, 600)
    }

    // targetSdk 35 forces edge-to-edge, so the window no longer shrinks for the
    // keyboard (adjustResize) or stops below the status bar on its own. Inset the
    // root by hand. Using margins rather than padding resizes the scroll view, and
    // a scroll view that shrinks scrolls its focused field back into view.
    private fun applyWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                topMargin = bars.top
                leftMargin = bars.left
                rightMargin = bars.right
                bottomMargin = maxOf(bars.bottom, ime.bottom)
            }
            WindowInsetsCompat.CONSUMED
        }
    }

    // ---- Navigation -------------------------------------------------------

    private fun showScreen(next: Screen) {
        if (screen == Screen.REPORT && next != Screen.REPORT) {
            reportMessageDraft = ""
            reportEmailDraft = null
            reportLogsDraft = true
            Session.reportError = null
        }
        screen = next
        backCallback.isEnabled = next != Screen.HOME
        currentFocus?.clearFocus()
        configureToolbar()
        render()
        binding.scroll.scrollTo(0, 0)
    }

    private fun configureToolbar() {
        val toolbar = binding.toolbar
        toolbar.menu.clear()
        if (screen == Screen.HOME) {
            toolbar.title = ""
            toolbar.navigationIcon = null
            toolbar.setNavigationOnClickListener(null)
            brandView.visibility = View.VISIBLE
            toolbar.inflateMenu(R.menu.home_menu)
            toolbar.menu.findItem(R.id.menu_sign_out).title = tinted(getString(R.string.btn_sign_out), R.color.bad)
            toolbar.menu.findItem(R.id.menu_build).title =
                tinted(getString(R.string.menu_build, BuildConfig.VIRTUE_BUILD_LABEL), R.color.ink_3)
            showAccountItems(signedIn(statusJson()))
        } else {
            brandView.visibility = View.GONE
            toolbar.title = when (screen) {
                Screen.SETUP_STEPS -> getString(R.string.menu_setup_steps)
                Screen.STATUS_DETAILS -> getString(R.string.btn_status_details)
                Screen.MONITORS -> getString(R.string.menu_what_virtue_monitors)
                Screen.LICENSES -> getString(R.string.menu_licenses)
                else -> getString(R.string.btn_report_bug)
            }
            toolbar.setNavigationIcon(R.drawable.ic_arrow_back)
            toolbar.setNavigationContentDescription(R.string.nav_back)
            toolbar.setNavigationOnClickListener { onBackPressedDispatcher.onBackPressed() }
        }
    }

    private fun showAccountItems(signedIn: Boolean) {
        binding.toolbar.menu.findItem(R.id.menu_sign_out)?.isVisible = signedIn
        binding.toolbar.menu.findItem(R.id.menu_delete_account)?.isVisible = signedIn
    }

    private fun tinted(text: String, color: Int) = SpannableString(text).apply {
        setSpan(ForegroundColorSpan(getColor(color)), 0, length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    private fun onMenuItem(item: android.view.MenuItem): Boolean {
        when (item.itemId) {
            R.id.menu_setup_steps -> showScreen(Screen.SETUP_STEPS)
            R.id.menu_status_details -> showScreen(Screen.STATUS_DETAILS)
            R.id.menu_what_virtue_monitors -> showScreen(Screen.MONITORS)
            R.id.menu_report_issue -> showScreen(Screen.REPORT)
            R.id.menu_licenses -> showScreen(Screen.LICENSES)
            R.id.menu_sign_out -> logout()
            // Deletion is in the web app's Settings, and Google Play requires
            // a way to reach it from the app (CLIENT-037).
            R.id.menu_delete_account -> runCatching {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(webAppUrl(statusJson(), "/settings"))))
            }
            else -> return false
        }
        return true
    }

    /** The V logo and "Virtue Initiative", together one link to the website. */
    private fun buildBrandView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        isClickable = true
        isFocusable = true
        minimumHeight = dp(48)
        val outValue = android.util.TypedValue()
        theme.resolveAttribute(android.R.attr.selectableItemBackground, outValue, true)
        setBackgroundResource(outValue.resourceId)
        addView(ImageView(context).apply {
            setImageResource(R.drawable.ic_logo)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(dp(28), dp(30)).apply { marginEnd = dp(10) }
        })
        addView(TextView(context).apply {
            text = getString(R.string.app_title)
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 20f)
            typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
            setTextColor(color(R.color.ink))
        })
        contentDescription = getString(R.string.app_title)
        setOnClickListener {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://virtueinitiative.org")))
        }
        layoutParams = androidx.appcompat.widget.Toolbar.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.START or Gravity.CENTER_VERTICAL
        ).apply { marginStart = dp(16) }
    }

    // ---- Rendering --------------------------------------------------------

    private fun refreshUi() {
        if (screen == Screen.REPORT || screen == Screen.MONITORS || screen == Screen.LICENSES) return
        val y = binding.scroll.scrollY
        render()
        if (y > 0) binding.scroll.post { binding.scroll.scrollTo(0, y) }
    }

    private fun render() {
        if (screen != Screen.HOME) lastHomeKey = null
        detailsMessageView = null
        testButton = null
        // Licenses has its own list in place of the scrolling content.
        binding.scroll.visibility = if (screen == Screen.LICENSES) View.GONE else View.VISIBLE
        binding.licenses.visibility = if (screen == Screen.LICENSES) View.VISIBLE else View.GONE
        when (screen) {
            Screen.HOME -> renderHome()
            Screen.SETUP_STEPS -> renderSetupSteps()
            Screen.STATUS_DETAILS -> renderStatusDetails()
            Screen.MONITORS -> renderMonitors()
            Screen.REPORT -> renderReport()
            Screen.LICENSES -> renderLicenses()
        }
    }

    private fun statusJson(): JSONObject =
        NativeBridge.status()

    private fun lastScreenshotMs(json: JSONObject): Long = json.optLong("last_screenshot_at_ms", 0)

    // Read from the status snapshot the core holds in memory, which Home polls.
    private fun signedIn(json: JSONObject): Boolean = json.optBoolean("is_authenticated", false)

    // The pause lives in the core and outlasts the app (CORE-033).
    private fun paused(json: JSONObject): Boolean = json.optBoolean("monitoring_stopped", false)

    // The core picks the headline's row (CORE-010); only Accessibility and the loop are ours.
    // No status at all reads as signed out, as it did before the core reported a headline.
    private fun currentState(json: JSONObject = statusJson()): HomeHeadline = HomeHeadline.of(
        accessibilityConnected = VirtueAccessibilityService.isConnected(),
        coreHeadline = json.optString("headline", "signed_out"),
        loopRunning = VirtueAccessibilityService.isLoopRunning(),
    )

    private fun headline(state: HomeHeadline): String = getString(
        when (state) {
            HomeHeadline.A11Y_OFF -> R.string.status_a11y_off
            HomeHeadline.SIGNED_OUT -> R.string.status_signed_out
            HomeHeadline.PAUSED -> R.string.status_paused
            HomeHeadline.NEEDS_ATTENTION -> R.string.status_needs_attention
            HomeHeadline.ACTIVE -> R.string.status_monitoring
            HomeHeadline.WAITING, HomeHeadline.NOT_RUNNING -> R.string.status_waiting
        }
    )

    private fun tone(state: HomeHeadline): Tone = when (state) {
        HomeHeadline.A11Y_OFF, HomeHeadline.NEEDS_ATTENTION -> Tone.BAD
        HomeHeadline.SIGNED_OUT -> Tone.NEUTRAL
        HomeHeadline.ACTIVE -> Tone.GOOD
        else -> Tone.WARN
    }

    private fun formatClock(ms: Long): String {
        val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ms))
        return if (DateUtils.isToday(ms)) time
        else "${DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(ms))}, $time"
    }

    private fun renderHome() {
        val content = binding.content
        val json = statusJson()
        val state = currentState(json)
        showAccountItems(signedIn(json))

        // The sign-in form keeps focus and the keyboard while the user types, so
        // a refresh that changes nothing must not rebuild it. Only the guide
        // shows the permissions, so nothing else pays for asking Android.
        val permissions = state == HomeHeadline.A11Y_OFF && AccessibilitySetupGuide.permissionsGranted(this)
        val focus = HomeFocus.of(
            accessibilityConnected = state != HomeHeadline.A11Y_OFF,
            signedIn = signedIn(json),
            notificationsEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled(),
        )
        val key = homeScreenKey("${state.name}/${focus.name}/${Session.attempt != null}", json, permissions)
        if (lastHomeKey == key && content.childCount > 0) return
        lastHomeKey = key

        content.removeAllViews()
        loginErrorView = null
        signInButtons = emptyList()

        when (focus) {
            HomeFocus.SETUP_GUIDE -> {
                val guide = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(8) }
                }
                content.addView(guide)
                AccessibilitySetupGuide.renderGuide(this, guide, ::handleGuideAction, ::onConsentChanged)
            }
            HomeFocus.ALLOW_NOTIFICATIONS -> renderAllowNotifications(content)
            HomeFocus.SIGN_IN -> renderSignIn(content)
            HomeFocus.STATUS -> renderStatusFocus(content, state, json)
        }
    }

    /** Signed out with notifications off: sign-in waits for them (CLIENT-030). */
    private fun renderAllowNotifications(content: LinearLayout) {
        content.addView(text(getString(R.string.allow_notifications_title), 26f, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        }.topMargin(24))
        content.addView(text(getString(R.string.allow_notifications_body), 16f, R.color.ink_3).topMargin(8))
        content.addView(filledButton(getString(R.string.btn_allow_notifications)) { requestNotifications() }.topMargin(28))
    }

    private fun renderStatusFocus(content: LinearLayout, state: HomeHeadline, json: JSONObject) {
        val (icon, sentence) = when (state) {
            HomeHeadline.ACTIVE -> R.drawable.ic_ring_check to
                getString(R.string.sentence_active, formatClock(lastScreenshotMs(json)))
            HomeHeadline.WAITING -> R.drawable.ic_ring_dots to getString(R.string.sentence_waiting)
            HomeHeadline.NEEDS_ATTENTION -> R.drawable.ic_ring_alert to getString(R.string.sentence_needs_attention)
            HomeHeadline.NOT_RUNNING -> R.drawable.ic_ring_dots to getString(R.string.sentence_not_running)
            else -> R.drawable.ic_ring_pause to getString(R.string.sentence_paused)
        }
        content.addView(statusRing(tone(state), icon).topMargin(24))
        content.addView(text(headline(state), 26f, bold = true).apply {
            gravity = Gravity.CENTER
            ViewCompat.setAccessibilityHeading(this, true)
        }.topMargin(20))
        content.addView(text(sentence, 16f, R.color.ink_3).apply { gravity = Gravity.CENTER }.topMargin(8))

        val running = state == HomeHeadline.ACTIVE || state == HomeHeadline.WAITING ||
            state == HomeHeadline.NEEDS_ATTENTION
        if (running) {
            val partners = if (json.isNull("partner_count")) 0 else json.optInt("partner_count", 0)
            content.addView(
                filledButton(
                    getString(if (partners > 0) R.string.btn_add_more_partners else R.string.btn_add_partners)
                ) {
                    // Partners are managed in the web app, not from this client.
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(webAppUrl(json, "/partners"))))
                }.topMargin(28)
            )
            if (state == HomeHeadline.NEEDS_ATTENTION) {
                content.addView(tonalButton(getString(R.string.btn_report_bug)) { showScreen(Screen.REPORT) }.topMargin(12))
            }
            content.addView(tonalButton(getString(R.string.btn_pause_monitoring)) { toggleMonitoring() }.topMargin(12))
        } else {
            content.addView(
                filledButton(getString(R.string.btn_resume_monitoring)) { toggleMonitoring() }.topMargin(28)
            )
        }

        // CLIENT-040: not dismissible, and it changes nothing else on the view.
        unconfirmedEmail(json)?.let { email ->
            val reminder = Announcement(
                getString(R.string.msg_confirm_email, email),
                webAppUrl(json, "/settings"),
                Announcement.Level.WARNING,
            )
            content.addView(announcementView(reminder).topMargin(20))
        }
        // CLIENT-033: below the main actions, while signed in.
        Announcement.fromStatus(json)?.let { content.addView(announcementView(it).topMargin(20)) }
    }

    // CLIENT-033: info reads as a small link (or muted text without one);
    // warning and urgent sit on an orange or red background. With a url,
    // tapping it opens the url.
    private fun announcementView(announcement: Announcement): TextView {
        val open: (() -> Unit)? = announcement.url?.let { url ->
            {
                // A monitored phone may have no browser at all; a tap must not crash the app.
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (e: android.content.ActivityNotFoundException) {
                    android.util.Log.w("MainActivity", "no app can open the announcement link", e)
                }
            }
        }
        val view = when {
            announcement.prominent -> text(announcement.message, 15f, android.R.color.white, bold = true).apply {
                setPadding(dp(16), dp(12), dp(16), dp(12))
                background = GradientDrawable().apply {
                    cornerRadius = dp(8).toFloat()
                    setColor(
                        color(
                            if (announcement.level == Announcement.Level.URGENT) R.color.announcement_urgent
                            else R.color.announcement_warning
                        )
                    )
                }
                if (open != null) {
                    paintFlags = paintFlags or Paint.UNDERLINE_TEXT_FLAG
                    isClickable = true
                    isFocusable = true
                    setOnClickListener { open() }
                }
            }
            open != null -> linkText(announcement.message, onClick = open).apply {
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                paintFlags = paintFlags or Paint.UNDERLINE_TEXT_FLAG
            }
            else -> text(announcement.message, 14f, R.color.ink_3)
        }
        if (!announcement.prominent) view.gravity = Gravity.CENTER
        return view
    }

    // ---- Sign in ----------------------------------------------------------

    // inputType decides single or multiple lines by itself. Calling setSingleLine
    // on top would replace the password field's masking.
    private fun outlinedField(hint: String, input: Int, ime: Int, autofill: String?): Pair<TextInputLayout, TextInputEditText> {
        val layout = TextInputLayout(
            this, null, com.google.android.material.R.attr.textInputOutlinedStyle
        ).apply {
            this.hint = hint
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        val edit = TextInputEditText(layout.context).apply {
            inputType = input
            imeOptions = ime
            if (autofill != null) setAutofillHints(autofill)
        }
        layout.addView(edit)
        return layout to edit
    }

    private fun renderSignIn(content: LinearLayout) {
        val initError = NativeBridge.ensureInitialized(this)
        if (initError != null) {
            content.addView(statusRing(Tone.BAD, R.drawable.ic_ring_alert).topMargin(24))
            content.addView(text(getString(R.string.status_core_failed), 26f, bold = true).apply {
                gravity = Gravity.CENTER
            }.topMargin(20))
            content.addView(
                text(getString(R.string.msg_core_init_failed, initError), 16f, R.color.ink_3)
                    .apply { gravity = Gravity.CENTER }.topMargin(8)
            )
            return
        }

        Session.attempt?.let { renderWaiting(content, it); return }

        content.addView(text(getString(R.string.sign_in_title), 26f, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        }.topMargin(8))
        content.addView(text(getString(R.string.sign_in_sentence), 16f, R.color.ink_3).topMargin(8))

        val (deviceLayout, device) = outlinedField(
            getString(R.string.device_name_hint_default, androidDeviceName()),
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS,
            EditorInfo.IME_ACTION_DONE,
            null,
        )
        deviceLayout.topMargin(20)
        device.setText(deviceDraft)
        device.doAfterTextChanged { deviceDraft = it?.toString().orEmpty() }
        device.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) { signIn(createAccount = false); true } else false
        }
        content.addView(deviceLayout)

        // CLIENT-034: the server is chosen here and nowhere else, so it can
        // only change by signing out first. It sits under Advanced so most
        // users never see it.
        if (serverDraft == null) {
            val remembered = rememberedServer(statusJson())
            serverDraft = remembered.orEmpty()
            signInAdvancedOpen = remembered != null
        }
        val (serverLayout, server) = outlinedField(
            getString(R.string.custom_server_hint),
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI,
            EditorInfo.IME_ACTION_DONE,
            null,
        )
        fun showDeviceAction() {
            device.imeOptions = if (signInAdvancedOpen) EditorInfo.IME_ACTION_NEXT else EditorInfo.IME_ACTION_DONE
        }
        server.setText(serverDraft)
        server.doAfterTextChanged {
            serverDraft = it?.toString().orEmpty()
            showLoginError(null)
        }
        server.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) { signIn(createAccount = false); true } else false
        }
        val (advancedHeader, advancedBody) = advancedSection(signInAdvancedOpen) { open ->
            signInAdvancedOpen = open
            // A hidden value never applies. Clearing the box also clears a
            // stale error.
            if (!open) server.setText("")
            showDeviceAction()
        }
        advancedBody.addView(serverLayout)
        content.addView(advancedHeader)
        content.addView(advancedBody)
        showDeviceAction()

        val signInButton = filledButton(getString(if (Session.startingLink) R.string.btn_signing_in else R.string.btn_sign_in)) {
            signIn(createAccount = false)
        }
        val createButton = tonalButton(getString(R.string.btn_create_account)) { signIn(createAccount = true) }
        signInButtons = listOf(signInButton, createButton)
        signInButtons.forEach { it.isEnabled = !Session.startingLink }
        content.addView(signInButton.topMargin(16))
        content.addView(createButton.topMargin(12))
        // CLIENT-004: directly below the buttons, plain red text, announced when it appears.
        val error = text("", 14f, R.color.bad).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }.topMargin(12) as TextView
        loginErrorView = error
        content.addView(error)
        showLoginError(Session.loginError)
    }

    /** The view while a link waits for approval in the browser (CLIENT-004). */
    private fun renderWaiting(content: LinearLayout, attempt: LinkAttempt) {
        val link = attempt.link
        content.addView(text(getString(R.string.link_waiting_title), 26f, bold = true).apply {
            ViewCompat.setAccessibilityHeading(this, true)
        }.topMargin(8))
        // Selectable, so it can be copied, and spoken letter by letter.
        content.addView(text(link.userCode, 40f, bold = true).apply {
            typeface = android.graphics.Typeface.MONOSPACE
            gravity = Gravity.CENTER
            setTextIsSelectable(true)
            contentDescription = DeviceLink.spokenCode(link.userCode)
        }.topMargin(24))
        content.addView(
            text(getString(R.string.link_enter_code, DeviceLink.withoutScheme(link.enterUrl)), 16f, R.color.ink_3)
                .topMargin(24)
        )
        content.addView(filledButton(getString(R.string.btn_open_browser_again)) {
            openLinkPage(attempt.openedUrl)
            lastHomeKey = null
            refreshUi()
        }.topMargin(24))
        content.addView(tonalButton(getString(R.string.btn_check_approved)) {
            attempt.checkedByUser = true
            Session.pollNow.trySend(Unit)
        }.topMargin(12))
        content.addView(tonalButton(getString(R.string.dialog_cancel)) { cancelSignIn() }.topMargin(12))
        attempt.note?.let {
            content.addView(text(it, 14f, if (attempt.paused) R.color.bad else R.color.ink_3).apply {
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            }.topMargin(12))
        }
        Session.linkNotice?.let { content.addView(text(it, 14f, R.color.bad).topMargin(12)) }
    }

    /** A page of the web app: the self-hosted server's own when the status names one (CLIENT-034). */
    private fun webAppUrl(json: JSONObject, path: String): String {
        val base = if (json.isNull("web_app_url")) "" else json.optString("web_app_url")
        return base.ifBlank { DEFAULT_WEB_APP_URL } + path
    }

    private fun showLoginError(message: String?) {
        Session.loginError = message
        loginErrorView?.text = message.orEmpty()
        loginErrorView?.visibility = if (message == null) View.GONE else View.VISIBLE
    }

    /** Starts a device link and opens its page: [createAccount] picks the sign-up page (CLIENT-004). */
    private fun signIn(createAccount: Boolean) {
        // A second sign-in would revoke the first one's new device (CORE-036),
        // which partners may be alerted about. The keyboard's Done action gets
        // here too, not only the buttons.
        if (Session.startingLink || Session.attempt != null) return

        // A request blocks waiting for a reply from the daemon loop thread,
        // so the loop must already be running before we call it. The loop is
        // only ever started by the accessibility service (on connect, or via
        // startLoop() after a sign-out stopped it) — require that first rather
        // than attempting a sign-in that can only time out.
        if (!VirtueAccessibilityService.isConnected()) {
            refreshUi()
            return
        }
        if (!VirtueAccessibilityService.isLoopRunning()) {
            VirtueAccessibilityService.startLoop()
        }

        val deviceName = deviceDraft.trim().ifBlank { null } ?: androidDeviceName()
        // CLIENT-034: blank means the default server, so the core gets no `server`.
        val server = serverDraft?.trim()?.ifBlank { null }

        showLoginError(null)
        Session.startingLink = true
        signInButtons.forEach { it.isEnabled = false }
        signInButtons.firstOrNull()?.text = getString(R.string.btn_signing_in)
        val app = applicationContext
        val signInsAtStart = Session.signIns
        Session.scope.launch {
            val reply = withContext(Dispatchers.IO) { NativeBridge.startLink(deviceName, server) }
            Session.startingLink = false
            // A cancelled sign-in went through meanwhile, so the device is signed in and this link
            // has nothing to do.
            if (Session.signIns != signInsAtStart) return@launch
            val link = if (reply.kind == "LinkStarted") PendingLink.fromReplyBody(reply.body) else null
            if (link == null) {
                // CLIENT-004: the core's sentence as it is; the native layer
                // has logged its code and details.
                Session.loginError = reply.errorMessage ?: CoreReply.FAILED_MESSAGE
                Session.activity?.showSignedOut()
                return@launch
            }
            val attempt = LinkAttempt(link, deviceName, server, if (createAccount) link.signupUrl else link.linkUrl)
            Session.attempt = attempt
            Session.activity?.apply {
                openLinkPage(attempt.openedUrl)
                lastHomeKey = null
                refreshUi()
            }
            waitForApproval(app, attempt)
        }
    }

    private fun cancelSignIn() {
        Session.attempt?.cancelled = true
        Session.attempt = null
        Session.loginError = null
        // An answer already in flight still counts: if it is LoggedIn the device is signed in.
        Session.pollNow.trySend(Unit)
        showSignedOut()
    }

    /** Opens the link's page in a Custom Tab, or the browser, and says so when nothing can (CLIENT-004). */
    private fun openLinkPage(url: String) {
        val uri = Uri.parse(url)
        val opened = try {
            if (CustomTabsClient.getPackageName(this, null) != null) {
                CustomTabsIntent.Builder().build().launchUrl(this, uri)
            } else {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
            }
            true
        } catch (e: android.content.ActivityNotFoundException) {
            android.util.Log.w("MainActivity", "no app can open the sign-in page", e)
            false
        }
        Session.linkNotice = if (opened) null else getString(R.string.msg_no_browser)
    }

    internal fun showSignedOut() {
        lastHomeKey = null
        refreshUi()
    }

    internal fun onSignedIn() {
        // The next sign-in form starts from what was just used (CLIENT-034).
        serverDraft = null
        lastHomeKey = null
        configureToolbar()
        refreshUi()
    }

    // ---- Sign out, pause, resume -----------------------------------------

    private fun logout() {
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.dialog_sign_out_title))
            .setMessage(getString(R.string.dialog_sign_out_message))
            .setPositiveButton(getString(R.string.btn_sign_out)) { _, _ ->
                val app = applicationContext
                // A logout request waits for the daemon loop.
                val connected = VirtueAccessibilityService.isConnected()
                if (connected && !VirtueAccessibilityService.isLoopRunning()) {
                    VirtueAccessibilityService.startLoop()
                }
                Session.scope.launch {
                    withContext(Dispatchers.IO) {
                        NativeBridge.ensureInitialized(app)
                        // With Accessibility off no service runs the loop, so
                        // run it here just long enough to log out.
                        if (!connected) launch { NativeBridge.nativeRunDaemonLoop() }
                        val error = NativeBridge.logout()
                        if (!connected) NativeBridge.nativeStopDaemon()
                        error
                    }.let { error ->
                        finishSignOut(
                            error,
                            signedOut = {
                                VirtueAccessibilityService.stopLoop()
                                ScreenshotService.stop(app)
                                Session.activity?.apply {
                                    lastHomeKey = null
                                    configureToolbar()
                                    refreshUi()
                                }
                            },
                            showError = { message ->
                                android.util.Log.w("MainActivity", "sign out failed: $message")
                                Session.activity?.showSignOutError(message)
                            },
                        )
                    }
                }
            }
            .setNegativeButton(getString(R.string.dialog_cancel), null)
            .show()
    }

    private fun toggleMonitoring() {
        val isRunning = !paused(statusJson())
        // Resuming needs Accessibility; without it the guide takes the place of
        // the question (CLIENT-011).
        if (!VirtueAccessibilityService.isConnected()) {
            refreshUi()
            return
        }
        val title = if (isRunning) getString(R.string.dialog_pause_title) else getString(R.string.dialog_resume_title)
        val message = if (isRunning) getString(R.string.dialog_pause_message) else getString(R.string.dialog_resume_message)
        val confirm = if (isRunning) getString(R.string.dialog_pause_confirm) else getString(R.string.dialog_resume_confirm)

        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(confirm) { _, _ ->
                // The loop keeps running either way; the core pauses and
                // resumes (CORE-033). Both wait for the loop, so start it
                // first if it is not running, as sign-in does. A failure
                // leaves monitoring as it was and says why (CLIENT-011).
                if (!VirtueAccessibilityService.isLoopRunning()) {
                    VirtueAccessibilityService.startLoop()
                }
                lifecycleScope.launch(Dispatchers.IO) {
                    val error = if (isRunning) {
                        NativeBridge.noteUserStop("android_pause_button")
                    } else {
                        NativeBridge.noteUserStart()
                    }
                    ScreenshotService.refreshNotification()
                    withContext(Dispatchers.Main) {
                        refreshUi()
                        if (error != null) showToggleError(isRunning, error)
                    }
                }
            }
            .setNegativeButton(getString(R.string.dialog_cancel), null)
            .show()
    }

    /** Shows the core's message as it is (CLIENT-005). */
    private fun showSignOutError(error: String) {
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.dialog_sign_out_failed_title))
            .setMessage(error)
            .setPositiveButton(getString(R.string.a11y_warning_button_ok), null)
            .show()
    }

    /** Shows the core's message as it is (CLIENT-015). */
    private fun showToggleError(pausing: Boolean, error: String) {
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(if (pausing) R.string.dialog_pause_failed_title else R.string.dialog_resume_failed_title))
            .setMessage(error)
            .setPositiveButton(getString(R.string.a11y_warning_button_ok), null)
            .show()
    }

    // ---- Setup Steps ------------------------------------------------------

    private fun renderSetupSteps() {
        val content = binding.content
        content.removeAllViews()
        val on = VirtueAccessibilityService.isConnected()
        content.addView(text(getString(if (on) R.string.setup_steps_on else R.string.setup_steps_off), 16f, R.color.ink_3).topMargin(8))
        val list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(16) }
        }
        content.addView(list)
        AccessibilitySetupGuide.renderSteps(this, list, ::handleGuideAction, ::onConsentChanged)
    }

    // The disclosure and what replaces it differ in length, and the
    // notification's tap target depends on the answer (CLIENT-037).
    private fun onConsentChanged() {
        binding.scroll.scrollTo(0, 0)
        ScreenshotService.refreshNotification()
    }

    private fun openAccessibilitySettings() {
        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }

    private fun openAppInfo() {
        startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                .setData(Uri.fromParts("package", packageName, null))
        )
    }

    private fun openAppList() {
        startActivity(Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS))
    }

    private fun handleGuideAction(action: AccessibilitySetupGuide.Action) {
        when (action) {
            AccessibilitySetupGuide.Action.REQUEST_PERMISSIONS -> requestPermissions()
            AccessibilitySetupGuide.Action.ACCESSIBILITY_SETTINGS -> openAccessibilitySettings()
            AccessibilitySetupGuide.Action.APP_INFO -> openAppInfo()
            AccessibilitySetupGuide.Action.APP_LIST -> openAppList()
        }
    }

    /**
     * The guide's "Request permissions" button (CLIENT-030). Notifications must be
     * allowed before sign-in; the battery exemption is optional. Each tap moves on to whatever is still missing, so it never does
     * nothing while the button is enabled.
     */
    private fun requestPermissions() {
        val notificationsOn = NotificationManagerCompat.from(this).areNotificationsEnabled()
        when {
            !notificationsOn && canPromptForNotifications() -> promptForNotifications(askBattery = true)
            !batteryExempt() -> requestBatteryExemption()
            !notificationsOn -> openNotificationSettings()
        }
    }

    /** Home's "Allow notifications" button: the prompt, or the app's notification settings once Android won't show it. */
    private fun requestNotifications() {
        if (canPromptForNotifications()) {
            promptForNotifications(askBattery = false)
        } else {
            openNotificationSettings()
        }
    }

    private fun promptForNotifications(askBattery: Boolean) {
        getSharedPreferences(PREFS_PERMISSIONS, MODE_PRIVATE).edit()
            .putBoolean(KEY_NOTIFICATIONS_ASKED, true).apply()
        askBatteryNext = askBattery
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun openNotificationSettings() {
        runCatching {
            startActivity(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            )
        }
    }

    /**
     * Whether Android would show the notification prompt. Without the permission
     * to ask for (Android 12 and older, or notifications turned off in the app's
     * settings) it can't. After a second denial it silently refuses, which looks
     * the same as never having asked, unless we remember asking.
     */
    private fun canPromptForNotifications(): Boolean {
        if (Build.VERSION.SDK_INT < 33) return false
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) return false
        val asked = getSharedPreferences(PREFS_PERMISSIONS, MODE_PRIVATE).getBoolean(KEY_NOTIFICATIONS_ASKED, false)
        return !asked || shouldShowRequestPermissionRationale(permission)
    }

    private fun batteryExempt(): Boolean =
        getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)

    private fun requestBatteryExemption() {
        if (batteryExempt()) return
        // Android's dialog first. Some devices have no screen for it, and
        // then the list is the only way left (CLIENT-037).
        val dialog = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
            .setData(Uri.parse("package:$packageName"))
        if (runCatching { startActivity(dialog) }.isFailure) {
            runCatching { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
        }
    }

    // ---- What Virtue Monitors --------------------------------------------

    private fun renderMonitors() {
        val content = binding.content
        content.removeAllViews()
        content.addView(text(getString(R.string.monitoring_summary), 16f).topMargin(8))
        listOf(
            R.string.monitors_every_app,
            R.string.monitors_blurred,
            R.string.monitors_locked,
            R.string.monitors_no_input,
            R.string.monitors_who_sees,
        ).forEach { content.addView(bullet(getString(it))) }
        content.addView(linkText(getString(R.string.monitoring_learn_more)) {
            startActivity(
                Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("https://virtueinitiative.org/help/what-virtue-monitors/android")
                )
            )
        }.topMargin(12))
    }

    private fun bullet(text: String): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(14) }
        addView(text("•", 16f, R.color.ink_3).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(dp(20), ViewGroup.LayoutParams.WRAP_CONTENT)
        })
        addView(text(text, 16f, R.color.ink_2).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
    }

    // ---- Licenses ---------------------------------------------------------

    /** The third party notices (CLIENT-038), read once per activity off the main thread. */
    private fun renderLicenses() {
        val list = binding.licenses
        if (list.adapter != null) {
            list.setSelection(0)
            return
        }
        lifecycleScope.launch {
            val chunks = withContext(Dispatchers.IO) {
                runCatching { noticeChunks(assets.open(NOTICES_ASSET).bufferedReader().use { it.readText() }) }
                    .onFailure { android.util.Log.e("MainActivity", "could not read $NOTICES_ASSET", it) }
                    .getOrElse { listOf(getString(R.string.msg_licenses_failed)) }
            }
            // Selecting text needs focus. ListView blocks it for its items, and
            // setItemsCanFocus(true) alone doesn't lift that.
            list.itemsCanFocus = true
            list.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
            list.adapter = NoticesAdapter(this@MainActivity, chunks)
        }
    }

    // ---- Status Details ---------------------------------------------------

    private fun renderStatusDetails() {
        // Every field here comes from the shared core status payload
        // (client/core/SPEC.md CORE-010), so this screen shows the same things
        // as the desktop clients', plus the Android-specific rows below.
        val json = statusJson()
        val state = currentState(json)
        val loggedIn = signedIn(json)
        val content = binding.content
        content.removeAllViews()

        // `optString` renders a JSON null as the literal "null", so absent and
        // null values are both routed through `isNull` first.
        // Absent values read the same on every platform (CLIENT-007): plain
        // words in the summary rows, `<none>` or `<unknown>` under Advanced.
        val unknown = getString(R.string.details_unknown)
        fun optText(key: String, absent: String): String =
            if (json.isNull(key)) absent else json.optString(key, "").ifBlank { absent }
        fun optSeconds(key: String): String =
            if (json.isNull(key)) "<unknown>" else "${json.optLong(key, 0)}s"
        fun optTime(key: String): String = StatusTimestamp.full(json.optLong(key, 0))

        // Summary: dot, headline and one sentence.
        content.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            addView(statusDot(tone(state)))
            addView(text(headline(state), 22f, bold = true).apply {
                ViewCompat.setAccessibilityHeading(this, true)
            })
        })
        content.addView(text(getString(
            when (state) {
                HomeHeadline.ACTIVE -> R.string.summary_active
                HomeHeadline.SIGNED_OUT -> R.string.summary_signed_out
                HomeHeadline.A11Y_OFF -> R.string.summary_a11y_off
                HomeHeadline.PAUSED, HomeHeadline.NOT_RUNNING -> R.string.summary_paused
                HomeHeadline.WAITING -> R.string.sentence_waiting
                HomeHeadline.NEEDS_ATTENTION -> R.string.sentence_needs_attention
            }
        ), 16f, R.color.ink_3).topMargin(4))

        // Account
        val account = mutableListOf<DetailRow>()
        if (loggedIn) {
            account += DetailRow(
                Tone.GOOD, getString(R.string.details_signed_in), optText("account_email", unknown),
                getString(R.string.details_device_hint, optText("device_name", unknown)),
            )
            val partners = if (json.isNull("partner_count")) null else json.optInt("partner_count", 0)
            account += DetailRow(
                if ((partners ?: 0) > 0) Tone.GOOD else Tone.WARN,
                getString(R.string.details_partners),
                partners?.toString() ?: unknown,
                if (partners == 0) getString(R.string.details_partners_hint) else null,
            )
        } else {
            account += DetailRow(Tone.NEUTRAL, getString(R.string.details_account), getString(R.string.details_signed_out))
        }
        content.addView(sectionLabel(getString(R.string.details_group_account)))
        content.addView(detailGroup(account))

        // Android
        val connected = VirtueAccessibilityService.isConnected()
        val notificationsOn = NotificationManagerCompat.from(this).areNotificationsEnabled()
        val unrestricted = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        content.addView(sectionLabel(getString(R.string.details_group_android)))
        content.addView(detailGroup(listOf(
            DetailRow(
                if (connected) Tone.GOOD else Tone.BAD,
                getString(R.string.details_accessibility),
                getString(if (connected) R.string.details_on else R.string.details_off),
                if (connected) null else getString(R.string.details_accessibility_hint),
            ),
            DetailRow(
                if (notificationsOn) Tone.GOOD else Tone.WARN,
                getString(R.string.details_notifications),
                getString(if (notificationsOn) R.string.details_on else R.string.details_off),
                if (notificationsOn) null else getString(R.string.details_notifications_hint),
            ),
            DetailRow(
                if (unrestricted) Tone.GOOD else Tone.WARN,
                getString(R.string.details_battery),
                getString(if (unrestricted) R.string.details_battery_unrestricted else R.string.details_battery_optimized),
                getString(if (unrestricted) R.string.details_battery_hint_ok else R.string.details_battery_hint_fix),
            ),
        )))

        // Screenshots
        val lastShot = lastScreenshotMs(json)
        val pendingBatch = json.optInt("pending_batch_count", 0)
        content.addView(sectionLabel(getString(R.string.details_group_screenshots)))
        content.addView(detailGroup(listOf(
            DetailRow(
                if (lastShot > 0) Tone.GOOD else if (loggedIn) Tone.WARN else Tone.NEUTRAL,
                getString(R.string.details_last_screenshot),
                if (lastShot > 0) StatusTimestamp.short(lastShot) else getString(R.string.details_none),
            ),
            DetailRow(null, getString(R.string.details_waiting_upload), pendingBatch.toString()),
        )))

        // Problems: the newest error, if any. Core never clears these, so an old
        // one must not read as needing action.
        val recentErrors = json.optJSONArray("recent_errors")
        val errorRows = (0 until (recentErrors?.length() ?: 0)).mapNotNull { recentErrors?.optJSONObject(it) }.map { error ->
            error.optLong("at_ms", 0) to DetailRow(
                null, getString(R.string.details_recent_error), error.optString("message"),
                "${StatusTimestamp.full(error.optLong("at_ms", 0))} · ${error.optString("context")}",
            )
        }
        content.addView(sectionLabel(getString(R.string.details_group_problems)))
        content.addView(detailGroup(listOf(
            errorRows.firstOrNull()?.let { (atMs, row) ->
                val fresh = System.currentTimeMillis() - atMs < DateUtils.DAY_IN_MILLIS
                row.copy(
                    tone = if (fresh) Tone.WARN else Tone.NEUTRAL,
                    label = getString(R.string.details_recent_problems),
                )
            } ?: DetailRow(Tone.GOOD, getString(R.string.details_recent_problems), getString(R.string.details_none))
        )))

        // Advanced
        val skipReason = when (if (json.isNull("last_skip_reason")) "" else json.optString("last_skip_reason", "")) {
            "static_screen" -> "Screen unchanged since the last upload"
            "locked_or_screensaver" -> "Screen locked or screensaver active"
            "capture_failed" -> "Capture failed"
            else -> StatusTimestamp.NONE
        }
        // The capture loop is Android's daemon (CLIENT-007).
        val loopRunning = VirtueAccessibilityService.isLoopRunning()
        val monitorState = when {
            loopRunning && paused(json) -> "Paused"
            loopRunning -> "Running"
            else -> "Stopped"
        }
        val a11yStatus = when {
            loopRunning && paused(json) -> "Paused"
            loopRunning -> "Active"
            VirtueAccessibilityService.isConnected() -> "Connected (not running)"
            else -> "Not enabled"
        }
        val logFile = java.io.File(filesDir, "core-data/logs").listFiles()?.maxByOrNull { it.lastModified() }

        val (header, advancedBody) = advancedSection(advancedOpen) { advancedOpen = it }
        advancedBody.addView(detailGroup(listOf(
            DetailRow(null, "Device ID", optText("device_id", StatusTimestamp.NONE)),
            DetailRow(null, "API URL", optText("api_base_url", "<unknown>")),
            DetailRow(null, "Capture interval", optSeconds("capture_interval_seconds")),
            DetailRow(null, "Batch window", optSeconds("batch_window_seconds")),
            DetailRow(null, "Build", BuildConfig.VIRTUE_BUILD_LABEL),
            DetailRow(null, "Accessibility service", a11yStatus),
            DetailRow(null, "Monitor state", monitorState),
            DetailRow(null, "Waiting in batch", pendingBatch.toString()),
            DetailRow(null, "Pending requests", json.optInt("pending_request_count", 0).toString()),
            DetailRow(null, "Last batch upload", optTime("last_batch_at_ms")),
            DetailRow(null, "Last loop", optTime("last_loop_at_ms")),
            DetailRow(null, "Last attempt", optTime("last_screenshot_attempt_at_ms")),
            DetailRow(null, "Last screenshot", optTime("last_screenshot_at_ms")),
            DetailRow(null, "Last skip reason", skipReason),
            DetailRow(null, "Log file", logFile?.absolutePath ?: StatusTimestamp.NONE),
        ) + errorRows.ifEmpty {
            listOf(0L to DetailRow(null, getString(R.string.details_recent_errors), StatusTimestamp.NONE))
        }.map { it.second }))
        advancedBody.addView(tonalButton(getString(R.string.btn_open_log)) { openLogFile(logFile) }.topMargin(12))
        val test = tonalButton(getString(R.string.btn_take_test_screenshot)) { forceCapture() }
        val a11yConnected = VirtueAccessibilityService.isConnected()
        test.isEnabled = loggedIn && a11yConnected && !Session.capturing
        testButton = test
        advancedBody.addView(test.topMargin(8))
        val hint = if (loggedIn && !a11yConnected) getString(R.string.msg_force_capture_needs_accessibility) else Session.detailsMessage
        val message = text(hint.orEmpty(), 14f, R.color.ink_3).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = if (hint == null) View.GONE else View.VISIBLE
        }.topMargin(8) as TextView
        detailsMessageView = message
        advancedBody.addView(message)

        content.addView(header)
        content.addView(advancedBody)
    }

    /**
     * A collapsible "Advanced" section: a header that toggles the returned
     * body, telling [onToggle] the new state.
     */
    private fun advancedSection(open: Boolean, onToggle: (Boolean) -> Unit): Pair<View, LinearLayout> {
        var isOpen = open
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = if (isOpen) View.VISIBLE else View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        // CLIENT-039: label first, then an arrow in the label's color that points
        // right when collapsed and down when open.
        val chevron = ImageView(this).apply {
            setImageResource(R.drawable.ic_expand_more)
            imageTintList = ColorStateList.valueOf(color(R.color.ink_3))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            rotation = if (isOpen) 0f else -90f
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            isClickable = true
            isFocusable = true
            addView(text(getString(R.string.details_advanced), 14f, R.color.ink_3, bold = true).apply {
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
                )
            })
            addView(chevron)
            fun describe() {
                ViewCompat.setStateDescription(
                    this,
                    getString(if (isOpen) R.string.state_expanded else R.string.state_collapsed),
                )
            }
            describe()
            setOnClickListener {
                isOpen = !isOpen
                body.visibility = if (isOpen) View.VISIBLE else View.GONE
                chevron.rotation = if (isOpen) 0f else -90f
                describe()
                onToggle(isOpen)
            }
            ViewCompat.setAccessibilityDelegate(this, object : AccessibilityDelegateCompat() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.addAction(
                        if (isOpen) AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_COLLAPSE
                        else AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_EXPAND
                    )
                }

                override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean {
                    if (action == AccessibilityNodeInfoCompat.ACTION_EXPAND ||
                        action == AccessibilityNodeInfoCompat.ACTION_COLLAPSE
                    ) {
                        return host.performClick()
                    }
                    return super.performAccessibilityAction(host, action, args)
                }
            })
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        return header to body
    }

    /** Shows [message] under the Advanced buttons, clearing it after 2.5 s when [clear] is set. */
    private fun showDetailsMessage(message: String, clear: Boolean) {
        Session.detailsMessage = message
        Session.activity?.detailsMessageView?.apply {
            text = message
            visibility = View.VISIBLE
        }
        if (clear) {
            Session.scope.launch {
                delay(2500)
                if (Session.detailsMessage == message) {
                    Session.detailsMessage = null
                    Session.activity?.detailsMessageView?.visibility = View.GONE
                }
            }
        }
    }

    private fun forceCapture() {
        // CLIENT-008: no second request while one is running. Without
        // Accessibility no loop runs to answer it.
        if (Session.capturing || !VirtueAccessibilityService.isConnected()) return
        Session.capturing = true
        testButton?.isEnabled = false
        val app = applicationContext
        Session.scope.launch {
            // CLIENT-008: count down so the user can bring up the screen they want captured.
            for (left in TEST_SCREENSHOT_DELAY_SECONDS downTo 1) {
                val waiting = app.resources.getQuantityString(R.plurals.msg_force_capture_waiting, left, left)
                showDetailsMessage(waiting, clear = false)
                delay(1_000)
            }
            showDetailsMessage(app.getString(R.string.msg_force_capture_started), clear = false)
            // The native call waits for the batch to land, so its message
            // reports what actually happened rather than assuming an upload.
            val reply = withDeadline(FORCE_CAPTURE_DEADLINE_MS) {
                NativeBridge.forceCapture()
            } ?: CoreReply.error("timed out")
            Session.capturing = false
            Session.activity?.testButton?.isEnabled = VirtueAccessibilityService.isConnected()

            val message = reply.body?.takeIf { reply.kind == "Captured" }?.optString("message").orEmpty()
            if (message.isBlank()) {
                val error = reply.errorMessage ?: "unexpected reply ${reply.kind}"
                showDetailsMessage(app.getString(R.string.msg_force_capture_failed, error), clear = true)
            } else {
                showDetailsMessage(message, clear = true)
            }
        }
    }

    // ---- Report an Issue --------------------------------------------------

    private fun renderReport() {
        val content = binding.content
        content.removeAllViews()

        val (messageLayout, message) = outlinedField(
            getString(R.string.report_bug_what_happened),
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            EditorInfo.IME_FLAG_NO_ENTER_ACTION,
            null,
        )
        message.apply {
            minLines = 4
            maxLines = 8
            gravity = Gravity.TOP or Gravity.START
            setText(reportMessageDraft)
            doAfterTextChanged { reportMessageDraft = it?.toString().orEmpty() }
        }
        messageLayout.topMargin(8)
        val (emailLayout, email) = outlinedField(
            getString(R.string.report_bug_contact_email_label),
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
            EditorInfo.IME_ACTION_DONE,
            View.AUTOFILL_HINT_EMAIL_ADDRESS,
        )
        email.setText(reportEmailDraft ?: accountEmail(statusJson()))
        email.doAfterTextChanged { reportEmailDraft = it?.toString().orEmpty() }

        val logs = MaterialCheckBox(this).apply {
            text = getString(R.string.report_bug_attach_logs)
            isChecked = reportLogsDraft
            setOnCheckedChangeListener { _, checked -> reportLogsDraft = checked }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }
        val error = text(Session.reportError.orEmpty(), 14f, R.color.bad).apply {
            visibility = if (Session.reportError == null) View.GONE else View.VISIBLE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }.topMargin(8) as TextView
        val send = filledButton(getString(R.string.btn_send_report)) {}
        send.isEnabled = !Session.sendingReport

        fun submit(body: String, contactEmail: String) {
            val attachLogs = logs.isChecked
            val app = applicationContext
            Session.sendingReport = true
            send.isEnabled = false
            Session.scope.launch {
                val failure = withContext(Dispatchers.IO) {
                    NativeBridge.reportIssue(body, contactEmail, attachLogs)
                }
                Session.sendingReport = false
                if (failure != null) Session.reportError = app.getString(R.string.report_bug_send_failed)
                Session.activity?.onReportFinished(failure == null)
            }
        }

        send.setOnClickListener {
            if (Session.sendingReport) return@setOnClickListener
            val body = message.text?.toString()?.trim().orEmpty()
            if (body.isEmpty()) {
                Session.reportError = getString(R.string.report_bug_message_required)
                error.text = Session.reportError
                error.visibility = View.VISIBLE
                return@setOnClickListener
            }
            Session.reportError = null
            error.visibility = View.GONE
            val contactEmail = email.text?.toString()?.trim().orEmpty()
            if (!needsEmailWarning(signedIn(statusJson()), contactEmail)) {
                submit(body, contactEmail)
                return@setOnClickListener
            }
            MaterialAlertDialogBuilder(this)
                .setMessage(R.string.dialog_report_no_email_message)
                .setPositiveButton(R.string.btn_add_email) { _, _ ->
                    email.requestFocus()
                    WindowCompat.getInsetsController(window, email).show(WindowInsetsCompat.Type.ime())
                }
                .setNegativeButton(R.string.btn_send_anyway) { _, _ ->
                    if (!Session.sendingReport) submit(body, contactEmail)
                }
                .show()
        }

        content.addView(messageLayout)
        content.addView(emailLayout)
        content.addView(logs)
        content.addView(text(getString(R.string.report_bug_attach_logs_caption), 13f, R.color.ink_3).apply {
            setPadding(dp(12), 0, 0, 0)
        })
        content.addView(error)
        content.addView(send.topMargin(20))
    }

    private fun onReportFinished(sent: Boolean) {
        if (sent) {
            if (screen == Screen.REPORT) showScreen(Screen.HOME)
            showReportSentDialog()
        } else if (screen == Screen.REPORT) {
            render()
        }
    }

    private fun showReportSentDialog() {
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.dialog_report_sent_title))
            .setMessage(getString(R.string.dialog_report_sent_message))
            .setPositiveButton(getString(R.string.btn_done), null)
            .show()
    }

    /**
     * Opens the newest rolling log file in a text viewer — an app-internal file
     * is otherwise unreachable to the user. Falls back to the share sheet when
     * no installed app can view `text/plain`, since that at least gets the file
     * somewhere the user can read it.
     */
    private fun openLogFile(logFile: java.io.File?) {
        if (logFile == null || !logFile.exists()) {
            showDetailsMessage(getString(R.string.open_log_unavailable), clear = true)
            return
        }
        // Hand out a `.txt` copy: a viewer that sniffs the type from the file
        // name may not render `.log` (or older builds' extensionless files),
        // and a copy keeps it off a file the daemon is still appending to.
        val readable = java.io.File(cacheDir, "logs").let { dir ->
            dir.mkdirs()
            java.io.File(dir, "virtue-log.txt").also { logFile.copyTo(it, overwrite = true) }
        }
        val uri = androidx.core.content.FileProvider.getUriForFile(
            this,
            "$packageName.fileprovider",
            readable,
        )
        val view = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "text/plain")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (view.resolveActivity(packageManager) != null) {
            startActivity(Intent.createChooser(view, getString(R.string.open_log_chooser)))
            return
        }

        // No viewer installed (a bare emulator image, say) — hand the file to
        // whatever can take it instead, so the log still gets somewhere readable.
        val share = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            startActivity(Intent.createChooser(share, getString(R.string.open_log_chooser)))
        } catch (e: android.content.ActivityNotFoundException) {
            android.util.Log.w("MainActivity", "no app can open or receive the log file", e)
            showDetailsMessage(getString(R.string.open_log_no_viewer), clear = true)
        }
    }

    private companion object {
        const val FORCE_CAPTURE_DEADLINE_MS = 30_000L
        const val KEY_SCREEN = "screen"
        const val TEST_SCREENSHOT_DELAY_SECONDS = 10
        const val KEY_ADVANCED_OPEN = "advanced_open"
        const val KEY_SIGN_IN_ADVANCED_OPEN = "sign_in_advanced_open"
        const val KEY_DEVICE = "device"
        const val KEY_SERVER = "server"
        /** The default server's web app. A self-hosted server names its own (CLIENT-034). */
        const val DEFAULT_WEB_APP_URL = "https://app.virtueinitiative.org"
        const val KEY_REPORT_MESSAGE = "report_message"
        const val KEY_REPORT_EMAIL = "report_email"
        const val KEY_REPORT_LOGS = "report_logs"
        const val PREFS_PERMISSIONS = "permissions"
        const val KEY_NOTIFICATIONS_ASKED = "notifications_asked"
    }
}

/**
 * Asks for the result every poll interval, or at once when the user comes
 * back, one request at a time, until the link ends (CORE-036).
 */
private suspend fun waitForApproval(app: Context, attempt: LinkAttempt) {
    var step: LinkStep = LinkStep.KeepWaiting
    var failingSinceMs: Long? = null
    while (step !is LinkStep.SignedIn && step !is LinkStep.End) {
        if (attempt.paused) Session.pollNow.receive()
        else withTimeoutOrNull(attempt.link.pollIntervalMs) { Session.pollNow.receive() }
        if (attempt.cancelled) break
        // Without the service nothing runs the loop, so the request could only fail. The setup
        // guide shows meanwhile, and the wait goes on once the service is back.
        if (!VirtueAccessibilityService.isConnected()) {
            if (System.currentTimeMillis() < attempt.link.expiresAtMs) continue
            Session.loginError = DeviceLink.EXPIRED_MESSAGE
            break
        }
        if (!VirtueAccessibilityService.isLoopRunning()) VirtueAccessibilityService.startLoop()
        val reply = withContext(Dispatchers.IO) {
            NativeBridge.finishLink(attempt.link, attempt.deviceName, attempt.server)
        }
        Session.pollNow.tryReceive()
        val now = System.currentTimeMillis()
        step = DeviceLink.nextStep(
            DeviceLink.answerOf(reply), now, attempt.link.expiresAtMs, failingSinceMs, attempt.cancelled
        )
        val shown = attempt.note to attempt.paused
        when (step) {
            is LinkStep.KeepWaiting -> {
                failingSinceMs = null
                if (attempt.checkedByUser) attempt.note = app.getString(R.string.link_not_approved)
                else if (attempt.paused) attempt.note = null
                attempt.paused = false
                attempt.checkedByUser = false
            }
            is LinkStep.Retry -> failingSinceMs = failingSinceMs ?: now
            is LinkStep.Pause -> {
                attempt.paused = true
                attempt.checkedByUser = false
                attempt.note = step.message
            }
            is LinkStep.End -> Session.loginError = step.message
            is LinkStep.SignedIn -> {}
        }
        if (Session.attempt === attempt && shown != attempt.note to attempt.paused) Session.activity?.showSignedOut()
    }
    if (Session.attempt === attempt) Session.attempt = null
    if (step == LinkStep.SignedIn) {
        Session.signIns++
        // Cancel came too late to stop this one, so a sign-in started since has nothing to do.
        Session.attempt?.cancelled = true
        Session.attempt = null
        // Show the notification now, not at the next keep-alive run (CLIENT-030).
        ScreenshotService.start(app)
        Session.loginError = null
        bringAppForward(app)
    }
    Session.activity?.apply {
        if (step == LinkStep.SignedIn) onSignedIn() else showSignedOut()
    }
}

/** Closes the browser page by bringing this app's own activity back to the top of its task (CLIENT-004). */
private fun bringAppForward(app: Context) {
    val intent = Intent(app, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    try {
        app.startActivity(intent)
    } catch (e: RuntimeException) {
        // Android may refuse a start from the background; the app is still signed in.
        android.util.Log.w("MainActivity", "could not bring the app forward", e)
    }
}

/** Report an Issue's contact email prefill: the status's account email, or blank (CLIENT-016). */
internal fun accountEmail(status: JSONObject): String =
    // optString alone would read a JSON null as the text "null".
    if (status.isNull("account_email")) "" else status.optString("account_email")

/** The email to confirm while signed in and the account's email is not confirmed (CLIENT-040), or null. */
internal fun unconfirmedEmail(status: JSONObject): String? =
    if (status.optBoolean("is_authenticated", false) && status.optBoolean("email_unconfirmed", false))
        accountEmail(status).ifBlank { null }
    else null

/** Whether Send must warn first: signed out with no email, no one can reply (CLIENT-016). */
internal fun needsEmailWarning(signedIn: Boolean, contactEmail: String): Boolean =
    !signedIn && contactEmail.isBlank()

/** The server the sign-in form offers: the status's remembered server, or null (CLIENT-034). */
internal fun rememberedServer(status: JSONObject): String? =
    // optString alone would read a JSON null as the text "null".
    if (status.isNull("remembered_server")) null else status.optString("remembered_server")

/**
 * What the home screen shows, so a status refresh rebuilds it only when this
 * changes. The sign-in form keeps focus and the keyboard while the user types.
 */
internal fun homeScreenKey(
    state: String,
    status: JSONObject,
    permissionsGranted: Boolean,
): String {
    val partners = if (status.isNull("partner_count")) 0 else status.optInt("partner_count", 0)
    val lastScreenshot = status.optLong("last_screenshot_at_ms", 0)
    // CLIENT-033: a new announcement shows without waiting for anything else to change.
    val announcement = Announcement.fromStatus(status)
    return "$state/$permissionsGranted/$lastScreenshot/${partners > 0}/$announcement/${unconfirmedEmail(status)}"
}
