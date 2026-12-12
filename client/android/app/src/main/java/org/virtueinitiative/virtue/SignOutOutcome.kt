package org.virtueinitiative.virtue

/**
 * What the app does once the core has answered a sign-out request (CLIENT-005).
 * A failed sign-out leaves monitoring and the remembered email alone and shows
 * the error, because the device may still be signed in.
 */
internal fun finishSignOut(
    error: String?,
    signedOut: () -> Unit,
    showError: (String) -> Unit,
) {
    if (error == null) signedOut() else showError(error)
}
