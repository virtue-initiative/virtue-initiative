# Android client design

Why the Android-specific parts work the way they do. The behavior is specified in
`client/SPEC.md` (CLIENT-030 and CLIENT-037). For building and running, see
[README.md](README.md).

## What runs where

Everything runs in the app's process:

- **`VirtueAccessibilityService`** is both the capture permission and the host of the daemon
  loop. It takes screenshots with `AccessibilityService.takeScreenshot()` and runs
  `nativeRunDaemonLoop` while it is connected and monitoring isn't paused. Turning
  Accessibility off stops the loop. On Android 14 and later it also asks for
  `canRetrieveWindowContent` (`app/src/main/res/xml-v34/`), which Android requires before it lists the windows
  on the screen. Only the protected screen check uses it (CLIENT-041).
- **`ScreenshotService`** is a small foreground service that only holds the "Monitoring active"
  notification and keeps the process alive. If Android refuses to start it, monitoring carries
  on without it.
- **`KeepAliveWorker`** (WorkManager) and **`BootReceiver`** bring things back after the process
  is killed or the device reboots.
- **The Rust bridge** (`rust/src/lib.rs`) holds one `Daemon` for the process. The app asks it
  for everything through `nativeRequest`, which takes a core request as JSON and returns the
  reply (CORE-030); `NativeBridge.kt` and `CoreRequest.kt` build and read them. The only other
  calls are `nativeInit`, `nativeRunDaemonLoop` and `nativeStopDaemon`. The last two share a
  loop state, so a restart waits for a previous loop that is still flushing instead of failing
  (see `client/core/architecture.md`).

Capture runs in the Accessibility service (#386). MediaProjection was ruled out because it can't
be granted silently, some devices ask again after a reboot or after the
process is killed, and on Android 14+ each grant works only once. None of that fits unattended
monitoring. `ProjectionPermissionStore.kt` is a leftover MediaProjection helper that nothing uses.

## Updates

The app doesn't update itself, because Google Play forbids it and there is only one build.
Builds up to 0.1.10 did, from `https://virtueinitiative.org/android-update.json` (LAND-012).
Android lets such a build install the new APK without asking when it is its own installer of
record, since the permission that matters is the one the old build holds. `RetiredUpdater`
removes what the old updater left behind.
