package org.virtueinitiative.virtue

import org.junit.Assert.assertEquals
import org.junit.Test

class SignInTextTest {
    // CLIENT-004: the sign-in screen's words.
    @Test
    fun saysExactlyThis() {
        val strings = stringResources()
        mapOf(
            "common_email" to "Email",
            "common_password" to "Password",
            "common_device_name" to "Device name",
            "btn_sign_in" to "Sign in",
            "common_signing_in" to "Signing in…",
            "btn_sign_up" to "Don't have an account? Sign up",
            "msg_sign_in_required_fields" to "Enter your email and password.",
            "details_device_hint" to "Device: %1\$s",
        ).forEach { (name, text) -> assertEquals(name, text, strings[name]) }
    }
}
