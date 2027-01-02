package org.virtueinitiative.virtue.screen

import android.app.Instrumentation
import android.content.Context
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.work.Configuration
import androidx.work.WorkManager
import com.google.android.material.textfield.TextInputLayout
import java.time.Duration
import java.util.concurrent.CompletableFuture
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import org.robolectric.util.ReflectionHelpers
import org.virtueinitiative.virtue.MainActivity
import org.virtueinitiative.virtue.NativeBridge
import org.virtueinitiative.virtue.R
import org.virtueinitiative.virtue.VirtueAccessibilityService
import org.virtueinitiative.virtue.VirtueApp
import org.virtueinitiative.virtue.androidDeviceName

/**
 * The real screens, service and core against a real API, on the JVM. Run by
 * `just e2e-android-screens`, whose other half
 * (client/scripts/e2e-fake/android-screens.test.ts) starts the API and then
 * reads what the partner sees (TESTING.md).
 */
@RunWith(RobolectricTestRunner::class)
// Draws and encodes real pixels, so the picture the partner sees can be checked.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
// A plain Application, so WorkManager can be set up before VirtueApp runs.
@Config(
    sdk = [35],
    application = android.app.Application::class,
    shadows = [RateLimitedScreenshots::class, TwoColorScreen::class],
)
class ScreenStory {
    private val app = RuntimeEnvironment.getApplication()

    // CLIENT-037 CLIENT-030 CLIENT-034 CLIENT-041 CLIENT-011 CORE-011: sign in
    // and pause through the app's own screens.
    @Test
    fun signInAndPause() {
        val server = env("VIRTUE_STORY_SERVER")
        val email = env("VIRTUE_STORY_EMAIL")
        val password = env("VIRTUE_STORY_PASSWORD")
        val deviceName = env("VIRTUE_STORY_DEVICE")

        // Robolectric runs no androidx.startup providers.
        WorkManager.initialize(app, Configuration.Builder().build())
        Instrumentation.newApplication(VirtueApp::class.java, app).onCreate()

        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val activity = controller.get()
        val screen = { activity.window.decorView }

        click(screen, R.string.a11y_disclosure_agree)
        click(screen, R.string.btn_open_accessibility_settings)
        assertEquals(
            Settings.ACTION_ACCESSIBILITY_SETTINGS,
            shadowOf(activity).nextStartedActivity?.action,
        )

        // The user turns Virtue on in Settings and comes back.
        controller.pause().stop()
        val service = Robolectric.buildService(VirtueAccessibilityService::class.java).create().get()
        ReflectionHelpers.callInstanceMethod<Unit>(service, "onServiceConnected")
        controller.restart().start().resume()

        type(screen, app.getString(R.string.common_email), email)
        type(screen, app.getString(R.string.common_password), password)
        type(screen, app.getString(R.string.common_device_name_default, androidDeviceName()), deviceName)
        click(screen, R.string.common_advanced)
        type(screen, app.getString(R.string.common_custom_server_url), server)
        click(screen, R.string.btn_sign_in)

        // "Monitoring active" needs a screenshot the core took through the service.
        see(screen, R.string.common_headline_active)

        // Two captures in a row: Android refuses the second, and the service
        // waits and takes it again. A busy machine can take longer than the
        // limit between the two, so take the pair again until one is refused.
        waitFor("a refused screenshot") {
            val captures = CompletableFuture.supplyAsync {
                List(2) { VirtueAccessibilityService.capturePngForDaemon() }
            }
            waitFor("two captures") { captures.isDone }
            captures.get().forEach { assertNotNull(it) }
            RateLimitedScreenshots.refused > 0
        }

        click(screen, R.string.btn_pause_monitoring)
        val dialog = { ShadowDialog.getLatestDialog()!!.window!!.decorView }
        see(dialog, R.string.common_pause_confirm_title)
        click(dialog, R.string.dialog_pause_confirm)

        see(screen, R.string.common_headline_paused)
        // The process ends with this test, so the alert has to be out first.
        waitFor("the upload of the stop") {
            val status = NativeBridge.status()
            status.getInt("pending_request_count") == 0 && status.getInt("pending_batch_count") == 0
        }

        NativeBridge.nativeStopDaemon()
    }

    private fun env(name: String) =
        requireNotNull(System.getenv(name)) { "$name is not set: run just e2e-android-screens" }

    /** Runs what Android's main thread would, until [condition] holds. */
    private fun waitFor(what: String, screen: (() -> View)? = null, condition: () -> Boolean) {
        val deadline = System.nanoTime() + Duration.ofSeconds(60).toNanos()
        while (true) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(20))
            if (condition()) return
            check(System.nanoTime() < deadline) {
                // Read now, so it is the screen as it is when the wait gives up.
                val shown = screen?.let { " (screen: ${texts(it())})" }.orEmpty()
                "timed out waiting for $what$shown; status ${NativeBridge.status()}"
            }
            // Lets the core's threads run; Robolectric's clock keeps pace.
            Thread.sleep(20)
        }
    }

    private fun views(root: View): Sequence<View> = sequence {
        if (root.visibility != View.VISIBLE) return@sequence
        yield(root)
        if (root is ViewGroup) {
            for (i in 0 until root.childCount) yieldAll(views(root.getChildAt(i)))
        }
    }

    private fun text(root: () -> View, text: String): TextView? =
        views(root()).filterIsInstance<TextView>().firstOrNull { it.text.toString() == text }

    private fun see(root: () -> View, id: Int) {
        val wanted = app.getString(id)
        waitFor("\"$wanted\"", root) { text(root, wanted) != null }
    }

    private fun texts(root: View) =
        views(root).filterIsInstance<TextView>().map { it.text.toString() }.filter { it.isNotEmpty() }.toList()

    /** Taps what shows the string [id], or the closest thing around it that can be tapped. */
    private fun click(root: () -> View, id: Int) {
        val label = app.getString(id)
        // A heading can say the same as its button, so look for one to tap.
        fun target(): View? = views(root())
            .filterIsInstance<TextView>()
            .filter { it.text.toString() == label }
            .firstNotNullOfOrNull { label ->
                generateSequence<View>(label) { it.parent as? View }.firstOrNull { it.isClickable }
            }
        waitFor("a \"$label\" to tap", root) { target() != null }
        val view = target()!!
        check(view.isEnabled) { "$label is disabled" }
        view.performClick()
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** Types into the form field labeled [hint]. */
    private fun type(root: () -> View, hint: String, value: String) {
        fun field(): EditText? = views(root()).filterIsInstance<TextInputLayout>()
            .firstOrNull { it.hint?.toString() == hint }
            ?.editText
        waitFor("the \"$hint\" field", root) { field() != null }
        field()!!.setText(value)
    }
}
