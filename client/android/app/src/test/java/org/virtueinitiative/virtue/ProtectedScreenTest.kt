package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch

class ProtectedScreenTest {
    private val browser = ProtectedScreen.Window(1, isApp = true, packageName = "browser")
    private val bank = ProtectedScreen.Window(2, isApp = true, packageName = "bank")
    private val pinPrompt = ProtectedScreen.Window(3, isApp = false, packageName = null)
    private val unknown = ProtectedScreen.Window(4, isApp = true, packageName = null)

    // CLIENT-041: a browser counts in any size, another app only when the
    // picture is mostly black, and anything else falls back to the picture.
    @Test
    fun saysWhoBlockedTheScreenshot() {
        data class Case(
            val name: String,
            val expected: ProtectedScreen.Blocker?,
            val windows: List<ProtectedScreen.Window>,
            val secure: List<ProtectedScreen.Window>,
            val black: Boolean = true,
        )
        val all = listOf(browser, bank)
        val byBrowser = ProtectedScreen.Blocker.BROWSER
        val byOther = ProtectedScreen.Blocker.OTHER_APP
        listOf(
            Case("private browsing", byBrowser, listOf(browser), listOf(browser)),
            Case("a browser in split screen", byBrowser, all, listOf(browser), black = false),
            Case("a dark page in a normal tab", null, listOf(browser), emptyList()),
            Case("a normal tab next to a bank", null, all, listOf(bank), black = false),
            Case("a banking app", byOther, listOf(bank), listOf(bank)),
            Case("a bank over a normal tab", byOther, all, listOf(bank)),
            Case("a bank and private browsing", byBrowser, all, all),
            Case("a small protected window", null, listOf(bank), listOf(bank), black = false),
            Case("Android's PIN prompt", byOther, listOf(pinPrompt), listOf(pinPrompt)),
            Case("an app Android won't name", byOther, listOf(unknown), listOf(unknown)),
            Case("a black screen nobody protects", null, listOf(bank), emptyList()),
            Case("no windows", null, emptyList(), emptyList()),
        ).forEach { case ->
            val asked = mutableListOf<Int>()
            val result = ProtectedScreen.blocker(
                sdk = 34,
                disclosureAccepted = true,
                lockScreenShowing = false,
                mostlyBlack = case.black,
                windows = { case.windows },
                isBrowser = { it == "browser" },
                isSecure = { id -> asked += id; case.secure.any { it.id == id } },
            )
            assertEquals(case.name, case.expected, result)
            assertEquals("${case.name}: asked once each", asked.distinct(), asked)
        }
    }

    // CLIENT-041, CLIENT-037: no window is looked at on Android before 14, on
    // the lock screen, or before the user accepts the disclosure.
    @Test
    fun looksAtNoWindowWhenItMayNot() {
        fun check(sdk: Int = 34, accepted: Boolean = true, locked: Boolean = false) =
            ProtectedScreen.blocker(
                sdk,
                disclosureAccepted = accepted,
                lockScreenShowing = locked,
                mostlyBlack = true,
                windows = { throw AssertionError("looked at the windows") },
                isBrowser = { true },
                isSecure = { true },
            )
        assertNull(check(sdk = 33))
        assertNull(check(accepted = false))
        assertNull(check(locked = true))
    }

    // CLIENT-041: a browser opens every http and every https link.
    @Test
    fun aBrowserOpensEveryLink() {
        val handlers = mapOf("http" to setOf("browser", "old"), "https" to setOf("browser", "new"))
        listOf("browser" to true, "old" to false, "new" to false, "bank" to false)
            .forEach { (app, expected) ->
                assertEquals(app, expected, ProtectedScreen.isBrowser(app) { handlers.getValue(it) })
            }
    }

    // CLIENT-041, CLIENT-037: only Android 14 and later asks to retrieve window
    // content, and it asks for nothing beyond that.
    @Test
    fun onlyAndroid14AsksForWindowContent() {
        fun config(dir: String) = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/res/$dir/accessibility_service_config.xml")).documentElement.attributes
            .let { all -> (0 until all.length).map { all.item(it) } }
            .filter { it.nodeName.startsWith("android:can") || it.nodeName.endsWith("Flags") }
            .associate { it.nodeName.removePrefix("android:") to it.nodeValue }
        assertEquals(
            mapOf("canTakeScreenshot" to "true", "accessibilityFlags" to "flagReportViewIds"),
            config("xml"),
        )
        assertEquals(
            mapOf(
                "canTakeScreenshot" to "true",
                "canRetrieveWindowContent" to "true",
                "accessibilityFlags" to "flagReportViewIds|flagRetrieveInteractiveWindows",
            ),
            config("xml-v34"),
        )
    }

    // CLIENT-037: Android 14 and later has its own disclosure to accept.
    @Test
    fun theNewUseNeedsANewAgreement() {
        assertEquals(3, AccessibilityConsent.version(33))
        assertEquals(4, AccessibilityConsent.version(34))
    }

    // CLIENT-041: a blocked screenshot is taken again after a wait, and the
    // second one counts, so a short PIN prompt alerts nobody.
    @Test
    fun aBlockedScreenshotIsTakenAgain() {
        listOf(
            Triple(listOf("picture"), 0, "picture"),
            Triple(listOf("blocked", "picture"), 1, "picture"),
            Triple(listOf("blocked", "blocked"), 1, "blocked"),
        ).forEach { (captures, expectedWaits, expected) ->
            val left = captures.toMutableList()
            var waits = 0
            val result = ProtectedScreen.confirmed(
                isBlocked = { it == "blocked" },
                nothing = "nothing",
                wait = { waits++; true },
                capture = { left.removeAt(0) },
            )
            assertEquals(expected, result)
            assertEquals(expectedWaits, waits)
            assertTrue("$captures all used", left.isEmpty())
        }
    }

    // CLIENT-041: a screenshot Android refuses as too soon is taken once more
    // after a pause. Any other answer stands.
    @Test
    fun aScreenshotTooSoonAfterAnotherIsTakenAgain() {
        val tooSoon = AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT
        val broken = AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERNAL_ERROR
        listOf(
            listOf(null) to "take",
            listOf(broken) to "take",
            listOf(tooSoon, null) to "take pause take",
            listOf(tooSoon, tooSoon) to "take pause take",
        ).forEach { (answers, expected) ->
            val left = answers.toMutableList()
            val steps = mutableListOf<String>()
            ProtectedScreen.retryTooSoon(pause = { steps += "pause" }) {
                steps += "take"
                left.removeAt(0)
            }
            assertEquals(expected, steps.joinToString(" "))
        }
    }

    // CLIENT-041: with the screen off, the lock screen showing or the service
    // destroyed after the wait, no second screenshot is taken.
    @Test
    fun noSecondScreenshotOfALockedPhone() {
        data class Case(
            val name: String,
            val expected: String,
            val screenOn: Boolean = true,
            val locked: Boolean = false,
            val destroyed: Boolean = false,
        )
        listOf(
            Case("still in use", "second"),
            Case("screen off", "nothing", screenOn = false),
            Case("lock screen", "nothing", locked = true),
            Case("service destroyed", "nothing", destroyed = true),
        ).forEach {
            val destroyed = CountDownLatch(1)
            if (it.destroyed) destroyed.countDown()
            val left = mutableListOf("blocked", "second")
            val result = ProtectedScreen.confirmed(
                isBlocked = { shot -> shot == "blocked" },
                nothing = "nothing",
                wait = {
                    ProtectedScreen.waitToConfirm(
                        destroyed,
                        screenOn = { it.screenOn },
                        lockScreenShowing = { it.locked },
                        waitMs = 1,
                    )
                },
                capture = { left.removeAt(0) },
            )
            assertEquals(it.name, it.expected, result)
            assertEquals(it.name, if (it.expected == "second") 0 else 1, left.size)
        }
    }

    // CLIENT-041: destroying the service ends a wait that is under way.
    @Test(timeout = 5_000)
    fun destroyingTheServiceEndsTheWait() {
        val destroyed = CountDownLatch(1)
        val opener = Thread {
            Thread.sleep(50)
            destroyed.countDown()
        }
        opener.start()
        assertFalse(
            ProtectedScreen.waitToConfirm(
                destroyed,
                screenOn = { true },
                lockScreenShowing = { false },
                waitMs = 60_000,
            )
        )
        opener.join()
    }

    // CLIENT-041: at least 60% exactly black. Dark gray is not black.
    @Test
    fun mostlyBlackNeedsSixtyPercentExactlyBlack() {
        val black = 0xFF000000.toInt()
        val gray = 0xFF010101.toInt()
        fun screen(blackRows: Int) =
            ProtectedScreen.isMostlyBlack(80, 800) { _, y -> if (y < blackRows) black else gray }
        assertTrue(screen(800))
        assertTrue(screen(480))
        assertFalse("half a split screen", screen(400))
        assertFalse(screen(0))
        assertFalse(ProtectedScreen.isMostlyBlack(0, 0) { _, _ -> black })
    }
}
