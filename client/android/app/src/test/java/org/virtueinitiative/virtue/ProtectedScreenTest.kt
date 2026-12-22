package org.virtueinitiative.virtue

import android.accessibilityservice.AccessibilityService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.CountDownLatch

class ProtectedScreenTest {
    private val secure = AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW

    // CLIENT-041: every condition must hold, and any other answer about the
    // active window falls back to uploading the picture.
    @Test
    fun reportsOnlyWhenEveryConditionHolds() {
        data class Case(
            val name: String,
            val expected: Boolean,
            val sdk: Int = 35,
            val black: Boolean = true,
            val locked: Boolean = false,
            val error: Int? = AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW,
        )
        listOf(
            Case("a secure window", true),
            Case("Android 14", true, sdk = 34),
            Case("the lock screen", false, locked = true),
            Case("a picture that is not black", false, black = false),
            Case("a black screen that is not secure", false, error = null),
            Case(
                "no such window",
                false,
                error = AccessibilityService.ERROR_TAKE_SCREENSHOT_INVALID_WINDOW,
            ),
            Case(
                "asked too soon",
                false,
                error = AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT,
            ),
        ).forEach {
            assertEquals(
                it.name,
                it.expected,
                ProtectedScreen.blockedScreenshot(it.sdk, it.black, it.locked) { it.error },
            )
        }
    }

    // CLIENT-041: Android before 14 has no such check, so it is never asked.
    @Test
    fun olderAndroidIsNotAsked() {
        assertFalse(
            ProtectedScreen.blockedScreenshot(33, mostlyBlack = true, lockScreenShowing = false) {
                fail("asked about the active window")
                secure
            }
        )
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
