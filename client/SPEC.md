# Virtue Client Apps

This spec covers the platform apps (Linux, macOS, Windows, Android, iOS) that sit on top of the shared core. The core's own behavior (the daemon loop, screenshots, tamper detection, batching, upload, status fields) is specified in `client/core/SPEC.md` and cited here by `CORE-` IDs.

## CLIENT-001 Overview

Each platform app MUST run the shared core daemon (CORE-001) and supply only what the core cannot: screen capture, lock detection, system login/logout times and clocks (CLIENT-018), text recognition (CLIENT-019), a way for the user to sign in and out, a status display, and OS integration (autostart, updates, permissions).

All monitoring policy (capture cadence CORE-003, content detection CORE-004, uploads CORE-005, tamper detection CORE-002, status CORE-010) MUST come from the core. A platform MUST NOT reimplement it.

The default API URL, capture interval and batch window are fixed at build time on every platform. No platform has a configuration file the user edits. The only server setting a user can change is the server they sign in to (CLIENT-034).

## CLIENT-002 Where monitoring runs and stores state

| Platform | Monitoring process                                                     | State directory                                            |
| -------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| Linux    | `virtue daemon`, a systemd user service, separate from CLI and tray    | `$XDG_STATE_HOME/virtue` (default `~/.local/state/virtue`) |
| macOS    | `virtue-daemon daemon`, a LaunchAgent, separate from the menu bar app  | `~/Library/Application Support/virtue/state`               |
| Windows  | inside the resident app process                                        | `<base>\data` (see below)                                  |
| Android  | inside the app process, run by the Accessibility service               | app-private `core-data`                                    |
| iOS      | inside the Safari extension, one tick per extension message (CORE-015) | App Group `group.org.virtueinitiative.virtueios`           |

- The core state file MUST be `event_state.json` in the state directory (CORE-016).
- Linux MUST also use `$XDG_CONFIG_HOME/virtue` (default `~/.config/virtue`) as its config directory. A build made with `VIRTUE_INSTANCE=<name>` MUST use `virtue-<name>` for both directory names, its service name and its tray id. An empty instance name MUST behave as no instance.
- Windows MUST keep all of its files under one base directory, written `<base>` here. A packaged install MUST use `Virtue` in the package's local app data folder (`%LOCALAPPDATA%\Packages\<package family name>\LocalState\Virtue`), so its state is per Windows user and the OS deletes it at uninstall (CLIENT-014). An unpackaged or dev run uses `%PROGRAMDATA%\Virtue`.
- Before the native layer starts, a packaged launch that finds no `<base>` but a `%PROGRAMDATA%\Virtue` left by an older version MUST move it there: copy it to a temporary folder beside `<base>`, rename that folder to `<base>`, then delete the old folder. If the copy fails, the launch MUST use `%PROGRAMDATA%\Virtue` and try again next launch, so nothing recorded is lost. If another launch moved it first, the launch MUST use that copy. Only the launch that becomes the running instance MAY move it; a launch that hands off to a running instance MUST NOT, since that instance may still be using `%PROGRAMDATA%\Virtue`.

> OPEN: on Windows another account on the same PC is not monitored unless Virtue is installed and signed in there, and switching to it or signing out to use it looks like an ordinary lock or sign-out (CORE-002). Should the app report when another Windows account is used?

## CLIENT-003 Installing and first run

- Linux: the `.deb` MUST enable `virtue.service` globally for every user, start or restart it for every logged-in user, and enable the update timer only when the package was built with auto-update on (CLIENT-023). It MUST run each user's commands without a login shell, so a broken `~/.profile` or other login script cannot fail the install, and a failure for one user MUST NOT fail the install. A fresh install, not an upgrade, SHOULD end by telling the user to run `virtue login`. Before `virtue login`, the daemon runs with capture disabled.
- macOS: the first launch MUST open the main window, request Screen Recording (CLIENT-025), register the app as a login item, and install and start the daemon LaunchAgent (CLIENT-024).
- Windows: the app is installed from the Microsoft Store as an MSIX. Launching it MUST start monitoring in-process, create the tray icon, register the watchdog (CLIENT-028) and show the main window.
- Android: the app MUST require Android 11 (API 30) or later, the first version it can capture on (CLIENT-018), so older versions cannot install it.
- Android: the app MUST keep a signed-out user on the Accessibility setup guide until the Accessibility service is connected, and only then show the sign-in form (CLIENT-030). The app MUST NOT ask for the notification permission (Android 13+) or for exemption from battery optimization when it opens; the setup guide's first step MUST explain why both are wanted and offer a "Request permissions" button that asks for them (CLIENT-030). The guide MUST come after the Accessibility disclosure (CLIENT-037).
- iOS: after sign-in the user MUST be guided to turn on the Safari extension (CLIENT-032). Nothing is monitored until they do.

## CLIENT-004 Signing in

The sign-in form MUST take an email, a password and an optional device name, and MUST call CORE-008.

- Email and password MUST both be present before any request is made. Messages: macOS and iOS "Email is required" / "Password is required"; Windows "Email is required." / "Password is required."; Android "Enter your email and password."
- A blank device name MUST be replaced by the platform default: the hostname (Linux falls back to `linux-device`, macOS to `mac-device`), the Windows machine name, "Manufacturer Model" on Android (the model alone when it already starts with the manufacturer), or the iOS device name.
- On success the app MUST clear the password field and refresh its status.
- The form MUST offer a custom server (CLIENT-034).
- The form MUST offer a sign-up link to `https://app.virtueinitiative.org/signup` and, once signed in, a link to `https://app.virtueinitiative.org/partners` with the text: Add partners on the Virtue website. Open the Partners page and select "Invite partner".
- Sign-in needs a running daemon loop (CORE-007). macOS and Windows MUST fail with the core's `not_running` message (CORE-032) when the daemon or monitor is not running. Linux MUST show only the first sentence of that message, since restarting Virtue is not how a Linux user starts it, followed by the line "Run `virtue daemon start` to start it." (`virtue daemon stop` MUST omit that line). Android MUST show the Accessibility guide instead of attempting sign-in while the service is disconnected, and MUST restart a stopped loop before signing in.
- Linux `virtue login` MUST mask the typed password with `*`, abort on Ctrl+C or Ctrl+D, prompt `Device name [<hostname>]:` unless `--device-name` is given, and skip the email prompt when `--email` is given. On success it MUST print the capture probe result (CLIENT-020), the device id, the partners instruction and the monitoring summary, plus a warning when the probe failed.
- A failed sign-in MUST show the core's message (CORE-032) as it is, with no prefix or rewording of the app's own (Linux prints it after its usual `error:` prefix), so a rejected email or password, a server that cannot be reached and every other failure read the same on every platform. A failed sign-in MUST save nothing and leave the form usable.
- In an app with a sign-in form, the failed sign-in message MUST appear directly below the Sign in button, above the sign-up link, as plain red text with no banner and no icon. Screen readers MUST still announce it when it appears.

- An app MUST NOT delete the core's data directory to recover from a failed start or sign-in, since that discards queued events, alerts included. The core recovers unreadable state itself (CORE-017).

## CLIENT-005 Signing out and monitoring while signed out

Sign out MUST ask for confirmation with: Signing out will deactivate this device and stop monitoring. Anyone monitoring you may be alerted. Signing back in restores this device and alerts them again. (Linux prints it as a warning and defaults the prompt to No; `--yes` skips it. Windows shows "Anyone monitoring you may be alerted, and alerted again when you sign back in." on its own line, and leaves out the alert sentences from the main text.) Confirming MUST call CORE-009, which also drops the account email. Signing out offline works the same, and the server is told later (CORE-039).

While signed out, no screenshots are taken (CORE-009):

- Linux, macOS and Windows: the daemon MUST keep running, so signing in again works without restarting anything. The macOS menu bar MUST NOT offer Sign Out; it is in the window only.
- Android: sign-out MUST also stop the daemon loop and remove the persistent notification.
- iOS: sign-out MUST also turn the monitoring switch off (CLIENT-032).
- iOS: sign-out MUST also clear the previous account's Safari capture state, so the next sign-in does not inherit it: the last page and its title, the capture status and errors, a pending Capture Next Safari Page request and the saved frame. It MUST keep the facts about the device: whether the extension is on and the Safari permissions it reported.

When the server could not be reached, the unsent sign-out goes out the next time the core runs (CORE-039). An app MUST NOT add background work to make that sooner:

- Linux, macOS and Windows: the running daemon retries.
- Android: the loop is stopped, so it goes out when the loop next starts (the Accessibility service reconnecting, as after a reboot, or a sign-in) or when the app's process next starts.
- iOS: nothing ticks while signed out, so it goes out when the app's process next starts or at the next sign-in.

If sign-out fails, Android MUST show the error, and MUST leave monitoring running and the remembered email as they were, because the device may still be signed in.

## CLIENT-006 Status the user can see

Every app MUST show whether the user is signed in and a one-line monitoring headline, and MUST give access to Status Details (CLIENT-007). The headline is the first of these that matches:

| Headline                           | When                                                |
| ---------------------------------- | --------------------------------------------------- |
| a setup headline                   | a step the platform needs is not done               |
| "Signed out"                       | the core's `headline` is `signed_out`               |
| "Monitoring paused"                | the core's `headline` is `paused`                   |
| "Monitoring stopped"               | Linux, macOS and Windows: monitoring is not running |
| "Monitoring needs attention"       | the core's `headline` is `needs_attention`          |
| "Monitoring active"                | the core's `headline` is `active`                   |
| "Waiting for the first screenshot" | otherwise (`waiting`)                               |

The core works out the rows it can know and reports the first that matches as `headline` (CORE-010). Every app MUST take those rows from `headline`, not work them out again, so a paused device never shows as active after a restart of the app, the daemon or the device. Only the setup headlines, which are platform facts, and "Monitoring stopped", which a core that is not running cannot report, are the app's own.

The setup headlines are:

- macOS: "Screen Recording off" (CLIENT-025).
- Android: "Accessibility is off" (CLIENT-030).
- iOS: "Setup not finished" and "Safari permission needed" (CLIENT-032). These MUST come after "Signed out" and "Monitoring paused", because setup follows sign-in.

Every app MUST show its build label. Every GUI MUST show the "What Virtue Monitors" summary with a Learn more link to `https://virtueinitiative.org/help/what-virtue-monitors/<platform>`; Linux prints it after login and at the end of `virtue status --full`.

## CLIENT-007 Status Details

Status Details MUST render the CORE-010 fields, grouped as:

- Account: signed in, email, device name, partners.
- Queues: waiting in batch, last batch upload.
- Capture: daemon state, last loop, last attempt, last screenshot, last skip reason.
- Recent errors: each with its time, context and message, or a none marker.
- Advanced: device id, API URL, capture interval, batch window, and where the logs are (CLIENT-017).

Timestamps MUST be shown in local time followed by a relative age in parentheses, such as `2026-11-11 19:32:05 (5m ago)`. A summary row MAY shorten the time to the time of day, with the date added when it is not today, such as `7:32 PM (5m ago)`. The age MUST read `Ns ago` under a minute, `Nm ago` under an hour, `Nh Mm ago` under a day and `Nd Nh ago` from then on, rounded down and without a second unit of zero, or `in the future` for a timestamp ahead of now. Absent values MUST show `<none>`, or `<unknown>` for a setting or count the daemon has not reported (partners, API URL, capture interval, batch window). Summary rows shown above an Advanced section MUST instead use plain words, such as "None", "None yet" or "Unknown". Skip reasons MUST read "Screen unchanged since the last upload", "Screen locked or screensaver active", "Capture failed" or "An app blocked screenshots" (CORE-038).

- macOS adds Screen Recording on/off, the build and a Reveal Logs button. Windows adds an "Open log folder" button. Android adds "Open log file", which shares the newest log file with a text viewer, and says "No log file has been written yet." or "No app on this device can open a text file." when it cannot. Android's daemon state row is "Monitor state", reading "Running", "Paused" or "Stopped" for its capture loop.
- Linux Status Details is `virtue status --full`, which MUST leave out the Advanced group; `virtue status --advanced` MUST show every group. It MUST show the five newest errors.

## CLIENT-008 Test Screenshot

A signed-in user MUST be able to request a test screenshot. The app MUST wait 10 s before it calls CORE-021, so the user can bring up the screen they want captured. It MUST then poll status every 0.5 s for up to 20 s (the core's `ForceCapture` reply does this, CORE-030) and report one outcome, with the same wording on every platform:

- Uploaded: "Screenshot uploaded. Check the web Activity page to view it."
- Not taken, screen unchanged: "No screenshot was taken: the screen hasn't changed since the last one."
- Not taken, locked: "No screenshot was taken: the screen is locked or the screensaver is on."
- Capture failed: "The screen could not be captured. See the status page for details."
- Not taken, protected screen (CORE-038): "No screenshot was taken: an app on the screen blocks screenshots."
- Not taken, monitoring paused (CORE-033): "No screenshot was taken: monitoring is paused."
- Not taken, no reason: "No screenshot was taken."
- Still uploading at the deadline: "Screenshot captured, but it hasn't finished uploading yet. The client will keep trying in the background."

During the 10 s the app MUST count down once a second, showing "Taking screenshot in N seconds…" ("in 1 second…" for the last), and after it "Screenshot uploading…". Until the outcome is reported it MUST NOT start a second request. A failed request MUST show "Test screenshot failed: <error>". Transient messages clear after a few seconds (macOS 3 s, Android 2.5 s). Once the countdown ends, a request MUST NOT outlast 30 s: if the core has not answered by then, the app MUST show "Test screenshot failed: timed out" and re-enable the button. The message and the button MUST follow the screen showing them, including the one that signed in.

- Linux: `virtue test-screenshot`. macOS: window button and menu bar item, both disabled while Screen Recording is off. Windows: a window menu item and a tray item, both shown only while signed in; the tray shows the first waiting message, without counting down, and then the outcome in notification balloons. Android: "Take test screenshot" in the Advanced section of Status Details (CLIENT-030), disabled while Accessibility is off, with "Turn on Accessibility to take a test screenshot." under it.
- iOS: "Capture Next Safari Page" only records the request, without the 10 s wait; the extension captures the next Safari page it sees and uploads it with everything else waiting (CORE-021 via `tick_once`). The app does not wait for an outcome.

## CLIENT-009 Permissions

A missing capture permission MUST be explained in the app with steps to fix it. Capture attempts made while it is missing fail, and repeated failures reach partners as Capture Failed through the core.

- Linux: no OS permission. Capture needs a graphical session and a capture tool (CLIENT-018); `virtue login` probes it (CLIENT-020).
- macOS: Screen Recording (CLIENT-025).
- Windows: none.
- Android: the Accessibility service is the capture permission (CLIENT-030). Notifications and battery-optimization exemption are requested only from the setup guide's "Request permissions" button and are not required to capture.
- iOS: the Safari extension, its All Websites access and Private Browsing access (CLIENT-032).

## CLIENT-010 Starting automatically and staying running

Monitoring MUST start without user action after a reboot or sign-in to the OS, and SHOULD come back on its own after a crash. Starting this way MUST NOT end a stop the user chose (CORE-033): monitoring the user paused comes back paused, until the user resumes it (CLIENT-011).

- Linux: the user service starts with the graphical session and MUST restart 5 s after any exit (`Restart=always`). When the hardware clock is in local time it MUST wait up to 30 s for NTP sync before starting.
- macOS: the LaunchAgent MUST be `RunAtLoad` and `KeepAlive`. Every app launch MUST rewrite the agent if it changed, re-enable it and force-restart the daemon (`launchctl kickstart -k`). The app itself MUST be a login item.
- Windows: the package startup task (`VirtueTrayStartup`) MUST launch the app at sign-in, quietly into the tray; the watchdog relaunches it within a minute (CLIENT-028).
- Android: Android restarts the Accessibility service after boot, which starts the loop. On boot or package replacement, a signed-in app MUST start the persistent notification and a 15-minute keepalive job. The notification service MUST be sticky and MUST schedule its own restart 5 s after the app's task is removed.
- iOS: no background process. Monitoring runs only while the Safari extension is handling pages.

## CLIENT-011 Stopping or pausing monitoring

A signed-in user stopping monitoring MUST be asked to confirm, and a confirmed stop MUST be recorded with CORE-011 before monitoring stops, so partners see Monitoring Stopped by User and the gap is excused (CORE-002). If the stop could not be recorded, the app MUST show the error and leave monitoring running, on every platform. When it failed because nothing is monitoring at all (the macOS daemon is not running, or the Windows monitoring loop has ended), the app MUST also offer to quit anyway, with "Quit Anyway" (macOS) or "Exit anyway" (Windows); while the daemon or loop is running it MUST NOT. Monitoring then stays paused (CORE-033), through restarts of the app, the daemon and the device, until the user resumes it, which records Monitoring Resumed by User (CORE-022), or signs out or in again.

| Platform | Stop                                                                 | Resume                       | Source tag             | After stopping                                                                   |
| -------- | -------------------------------------------------------------------- | ---------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| Linux    | `virtue daemon stop [--yes]`                                         | `virtue daemon start`        | `cli_daemon_stop`      | service keeps running, paused                                                    |
| macOS    | "Stop Monitoring & Quit" (window), "Stop Monitoring and Quit" (menu) | "Resume Monitoring" (window) | `mac_app_stop`         | daemon stopped, stays paused; app quits and shows Paused when next opened        |
| Windows  | "Stop monitoring" (window), Exit (tray)                              | "Resume monitoring" (window) | `tray_stop_monitoring` | watchdog and relaunch task removed, app exits and shows Paused when next started |
| Android  | "Pause monitoring"                                                   | "Resume monitoring"          | `android_pause_button` | loop keeps running, paused; app stays open                                       |
| iOS      | "Pause Monitoring"                                                   | "Resume Monitoring"          | `ios_pause_button`     | monitoring switch off and core paused until resumed                              |

- Confirmation text: Linux "warning: stopping the daemon will alert people monitoring you." with the prompt defaulting to No; macOS "Stop monitoring and quit?" / "This will stop monitoring on this device and quit Virtue. People monitoring you may be alerted."; Windows "Stop monitoring and close Virtue?" / "This will stop monitoring on this device and close the main window and tray app." / "People monitoring you may be alerted."; Android and iOS "This will stop monitoring on this device. People monitoring you may be alerted."
- Linux `virtue daemon stop` MUST say "<service> is already stopped." and do nothing when the service is inactive, MUST say "Not signed in, so there is no monitoring to pause." and do nothing, recording no stop, while signed out, MUST say "Monitoring is already paused." and do nothing when monitoring is paused, and on success MUST say "Monitoring paused. Run `virtue daemon start` to resume." It MUST leave the service running.
- Linux `virtue daemon start` MUST start the service when it is inactive, then resume monitoring over IPC (CORE-022), waiting up to 30 s for a daemon it just started to answer. It MUST say "Monitoring resumed." when monitoring was paused, and fail with the error when the resume could not be sent.
- While signed out or paused, quitting MUST NOT ask for confirmation or record a user stop. macOS shows "Quit" in the menu and disables the window button.
- macOS quitting, paused or not, stops the daemon by unloading its agent, and Windows Exit ends the monitoring loop, so nothing keeps running from the app once it has quit. Each ends with the final upload attempt of CORE-014. The stop is in the state file, so the next launch starts paused (CORE-033), and a `user_stop` that final upload could not send goes out then.
- macOS and Windows resume without asking, from the Paused focus area (CLIENT-024, CLIENT-027). A failed resume MUST show its error there.
- Android resume MUST ask "Resume monitoring on this device?" and, if Accessibility is off, MUST show the setup guide instead. Pausing and resuming wait for the loop, so, as sign-in does, Android MUST start the loop first when it is not running.

## CLIENT-012 OS sign-out, shutdown and sleep

An OS sign-out or shutdown MUST stop the daemon cleanly without recording a user stop; the resulting gap is excused by login/logout evidence (CORE-002, CLIENT-018).

- Linux and macOS: the service manager's SIGTERM or SIGINT MUST make the daemon finish its current tick and exit (CORE-014).
- Windows: the app MUST stop monitoring when the tray host observes session logoff or system shutdown. Handling session end MUST NOT start a process and MUST NOT wait on anything slower than the daemon's final flush, so the OS never lists Virtue as preventing sign-out (see the event-log rule in CLIENT-018).
- macOS: the daemon MUST ask for an immediate batch upload after the system wakes from sleep.

## CLIENT-013 Updates

Shared rules for every platform that updates itself:

- A build made locally or for a pull request MUST NOT update itself: Linux only with `auto-update-enabled` = `1` (CLIENT-023), macOS only with a baked-in feed URL (CLIENT-026). Android does not update itself (CLIENT-037). Windows updates come from the Store listing or flight it was installed from (CLIENT-029). iOS updates come from TestFlight and the app does nothing itself.
- An update MUST follow the channel of the installed build: stable builds take stable releases, dev builds take dev releases (Linux, macOS).
- Installing an update MUST NOT require the user to stop monitoring first, and monitoring MUST NOT be stopped ahead of the install (macOS, Windows). The new version MUST come back on its own.
- A failed check or install MUST be retried later without user action.

## CLIENT-014 Uninstalling

- Linux: removing the package MUST remove the global enablement, disable the update timer, and stop and disable the service for every logged-in user, running each user's commands as CLIENT-003 does. Upgrades run the same stop, then CLIENT-003's start.
- macOS, Android and iOS: uninstalling is left to the OS; the apps do nothing at uninstall.
- Windows: an MSIX uninstall runs no app code, so the app MUST keep nothing outside the package that needs cleaning up. The device state lives in the package's own folder (CLIENT-002), which the OS deletes, so a reinstall starts signed out. The `VirtueResidentWatchdog` task (CLIENT-028) is the one thing the package does not own, and it MUST expire and be deleted by Task Scheduler on its own once the app stops renewing it. A task, script or helper MUST NOT run at or after uninstall to delete files.
- Uninstalling MUST NOT try to notify partners. They learn of it from missing activity and check-ins.

## CLIENT-015 Communication between UI and daemon

- Linux and macOS: the CLI, tray and app MUST reach the daemon over the Unix socket `daemon.sock` in the state directory (CORE-025). The macOS app MUST do so through one native function that takes a CORE-030 request and returns its reply.
- When the daemon is not running, status readers MUST fall back to computing status from `event_state.json` with `is_running` false (CORE-010), so a stopped daemon still reads as signed in, and Report an Issue MUST be answered the same way (CORE-030).
- Android, Windows and iOS: the app MUST reach the core through one native function that takes a CORE-030 request and returns its reply. Their other native functions MUST only set up the core, start and stop or tick the daemon loop, and report facts about the platform itself.
- The macOS app MUST distinguish a refused connection (Stopped) from a connection that does not answer (Unreachable, shown as "Unreachable (busy)") and MUST NOT treat Unreachable as stopped.
- Windows: besides the request function, a monitor call MUST return JSON with the monitor's `state`, its `lastError`, the `logDirectory` and the `buildLabel`. A reply or payload that is not JSON MUST surface as an error. A request that needs the monitor while it is not running MUST fail with the core's `not_running` code and message (CORE-032). Strings returned by the native layer MUST be released through it.
- Every app MUST show the `message` of an error reply (CORE-032) as it is, after any prefix a section gives (such as CLIENT-008's), MUST branch on its `code` and never on the message, and MUST log its `code` and `details`. A reply the app cannot read, or one with an empty message, MUST be handled as `failed` with that code's CORE-032 message, keeping what was received as the details.
- iOS: the app and the Safari extension MUST share the monitoring switch, the Capture Next Safari Page request and the extension's heartbeat and capture state through App Group defaults. Neither keeps a daemon loop running: each answers a request with `handle_once` (CORE-030), and the extension takes a requested capture by sending `ForceCapture`. Both MUST answer `Status` and `ReportIssue` from the state file, which either process may have changed.

## CLIENT-016 Report an Issue

Every app MUST let the user send a report to the Virtue Initiative team (API-042), signed in or not.

- A message is required. Blank input MUST be refused before sending: "Please describe the issue." in GUIs, "No message entered; nothing was sent." on Linux.
- A contact email is optional. GUIs prefill it with the account email from the status (CORE-010), also while the daemon is stopped, and leave it empty when the status has none. Linux asks for it only when not signed in.
- A blank contact email while signed out leaves no address to reply to (API-042), so choosing to send MUST NOT send yet. The app MUST show "We can't reply to you without your email address." with "Add email" and "Send anyway" (labels per CLIENT-035). "Add email" MUST return to the form with the message kept and the contact email field focused; "Send anyway" MUST send. Dismissing the warning MUST NOT send. While signed in the app MUST NOT warn. Linux MUST warn when its contact email prompt is left blank, asking "Add email?" (default Yes) and going on without one on No; it MUST NOT warn when `--message` or `--yes` is given, or when it did not ask for the email.
- When signed in, the report MUST be attributed to this device using credentials read from disk, so it works while the daemon is down.
- Platform details MUST be included and MUST never be empty: Linux "Linux <kernel>; <NAME> <VERSION>" from `/etc/os-release` (quotes stripped; a missing NAME drops that part; `unknown` when nothing is known); macOS "<product> <version> (Build <build>)" or "macOS (unknown version)"; Windows "<product>; <version> (Build <build>)" or "Windows (unknown version)".
- Logs: GUIs offer a checkbox, on by default, to attach recent logs (CLIENT-017), and MUST label it with "last two days". Linux always attaches the last two days of the service journal when there is one, and says how many KB it is. Logs MUST be redacted of known secrets and trimmed to the size limit, keeping the newest bytes.
- Linux MUST list exactly what will be sent and ask "Send this report?" (default Yes); `--yes` skips it, `--message` and `--contact-email` skip the prompts.
- Success MUST show "Thanks, your report was sent to the Virtue Initiative team." Failure MUST show the error; GUIs keep the form open.

## CLIENT-017 Diagnostic logs

- Linux: logs MUST go to the journal, readable with `journalctl --user -u virtue.service`. Other `virtue` commands MUST write logs to stderr, and only when `RUST_LOG` is set.
- macOS, Windows, Android and iOS: logs MUST be written to daily files `virtue.<date>.log`, keeping the 14 newest: `~/Library/Logs` (plus launchd fallback files `virtue-daemon-launchd.log` and `virtue-daemon-launchd.error.log`), `<base>\data\logs` (CLIENT-002), `core-data/logs` and the App Group `logs` directory.
- Setting up logging MUST be safe to repeat in one process: a second call MUST NOT fail or panic.
- Windows MUST also append app lifecycle and update events to `<base>\ui-startup.log`, including a line for a check that found no update.
- The log level MUST follow the build type; Linux and macOS also honor `RUST_LOG`.

## CLIENT-018 Platform signals

Each platform MUST supply the following to the core. A signal that cannot be read MUST fail safe: lock state reads as unlocked (falling back to the change check), and login/logout times read as unavailable.

| Platform | Capture                                                    | Locked or screensaver                                                                          | Last login                           | Last logout                                                                 |
| -------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------- |
| Linux    | all screens: `grim` on Wayland, else `import`, then `maim` | logind `LockedHint`, else freedesktop or GNOME screensaver `GetActive`                         | logind session start                 | last journal entry of the previous boot                                     |
| macOS    | every display as one image, via `screencapture`            | session screen-locked flag, or a screensaver process running                                   | newest real login in `last`          | newest of a `shutdown time` entry or a finished session's end in `last`     |
| Windows  | every monitor as one image                                 | screensaver running, the session's WTS flags say locked, or the input desktop cannot be opened | current logon session start          | newest of the registry `ShutdownTime` and the last System event before boot |
| Android  | default display via Accessibility (Android 11+)            | screen not interactive                                                                         | device boot time                     | unavailable                                                                 |
| iOS      | visible Safari tab                                         | (not used)                                                                                     | tamper detection disabled (CORE-002) | tamper detection disabled                                                   |

- Linux MUST prefer Wayland when both Wayland and X11 are available, and MUST treat "no graphical session detected", "x11 display unavailable", "unable to open x server" and "can't open display" (any case) as the session being absent rather than a capture fault.
- Linux previous-boot parsing MUST accept the timestamp as a number or a string of microseconds, and MUST return unavailable for no previous boot, an empty list or invalid JSON.
- macOS MUST capture every active display in one `screencapture` run and, with more than one, MUST combine them into one image placed as the displays are arranged, at the highest pixel density among them. If the captured images do not match the display list (a display was added or removed mid-capture), it MUST still combine every captured image, side by side.
- macOS `last` parsing MUST skip `reboot` and `shutdown` pseudo-entries when finding a login, MUST ignore sessions still logged in, and MUST compute a session's end from its start plus its duration.
- Windows MUST read the last System event before boot through the Event Log API (`EvtQuery`) and MUST NOT start a process for it. The value cannot change during a boot, so a successful read MUST be kept for the rest of the run, and a failed read MAY be retried at most once per minute.
- Windows event-log parsing MUST read the single-quoted `SystemTime` attribute and return unavailable for an empty result or a malformed timestamp.
- Wall-clock time MUST be UTC milliseconds since the epoch. The suspend-excluding clock (CORE-002) MUST be `CLOCK_MONOTONIC` on Linux, `mach_absolute_time` on macOS, unbiased interrupt time on Windows and `uptimeMillis` on Android. Both MUST be positive, and the suspend-excluding clock MUST advance. The boot clock (CORE-027) MUST count from boot including time spent suspended: `CLOCK_BOOTTIME` on Linux, `mach_continuous_time` on macOS, interrupt time on Windows and `elapsedRealtime` on Android. iOS does not supply one, and the core uses the system clock in its place.

## CLIENT-019 Text recognition for redaction

Each platform MUST supply an OCR engine for CORE-004 that returns every detected word with its pixel bounding box (origin top-left) plus the recognized text. A picture that can't be read, including one that can't be decoded, MUST be reported as a failure, never as no text (CORE-004). Recognition MUST free the memory it uses, so that a long-running daemon does not grow with each screenshot.

- Linux: Tesseract with English by default, using the language data bundled in the package and the system data otherwise, with automatic page layout. Words below confidence 50 MUST be dropped from the text but kept as boxes; a word with no confidence counts as 100. Lines with fewer than 3 characters MUST be dropped from the text. Paragraphs MUST be joined by a blank line and lines by a newline. HTML entities MUST be decoded.
- macOS and iOS: Apple Vision. Windows: Windows OCR.
- Android: ML Kit, called back from the core. Each record MUST be `text|left|top|right|bottom`; the word may contain `|`. Only empty records MUST be skipped, and a record that does not end in four whole numbers MUST fail the read. Recognition MUST fail with an initialization error if no engine was registered.

## CLIENT-038 Third party notices

Every app MUST ship the license notices for the third party material it distributes, so that each binary copy carries the copyright and license text those licenses require.

- Each platform MUST have its own notices file, listing only what that platform's app ships. All of them MUST come from one script (`just notices`), and MUST NOT be committed.
- A notices file MUST contain the contents of `THIRD_PARTY_NOTICES.md` and, for every Rust crate the app links, its name, version, source link and the full text of its license. Crates used only to build or test (build and dev dependencies) MUST be left out. Libraries the platform package bundles that are not Rust crates MUST be added with their own copyright and license text.
- Where a crate offers a choice of licenses, the notices MUST name the license chosen.
- The script MUST join the hard-wrapped lines of each paragraph into one line, so the text wraps to the width of the screen that shows it. It MUST keep blank lines, rules, list items, copyright lines, lines ending in a colon, tables and code as separate lines.
- The allowed licenses are MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, Unicode-3.0, Unlicense and CDLA-Permissive-2.0. MPL-2.0 is allowed only for the crates listed by name in the config (today `option-ext`, shipped unmodified). Generating the notices MUST fail when a crate's license is not allowed, cannot be determined, or has no license text. CI MUST generate every platform's file on each change to the Rust dependencies, so such a crate cannot be merged.
- macOS: the app MUST bundle the file as `THIRD_PARTY_NOTICES.txt` in the `Resources` folder of the app bundle, with the full text of Sparkle's `LICENSE` (which also covers the code it bundles) appended. Building MUST fail when that file cannot be found. iOS: the app MUST bundle the file as `THIRD_PARTY_NOTICES.txt` in the app's resources. iOS uses no Swift packages from outside the repo; if one is added, its license MUST be appended the same way.
- Android: the file MUST also list every library on the release build's runtime classpath, with its version and the full text of its license, and the open source notices Google ships inside the ML Kit and Google Play services libraries. A library under Google's own terms (the Android Software Development Kit License, the ML Kit Terms of Service) MUST be listed with a link to those terms, and those terms are allowed only for the libraries named in the build config. Building the app MUST fail when an Android library's license is not allowed or cannot be determined. Every build of the app MUST package the file.
- Windows: the file MUST also list every NuGet package the app project copies into the MSIX (not packages used only to build), with its version, a link to the project and the full text of its license, the notice files those packages ship, and the .NET runtime the MSIX carries with its license and third party notices. A package that declares its license as a file MUST be allowed only when the build config names it. The Windows App SDK framework package is installed by the Microsoft Store and is not in the MSIX, so the file MUST name it and link to its source. Building the MSIX MUST fail when a package's license is not allowed, cannot be determined or has no text, and the MSIX MUST contain the file as `THIRD_PARTY_NOTICES.txt` at its root, next to the executable.
- Linux: the package MUST install the file (CLIENT-022). macOS MUST show it under "Licenses" (CLIENT-024), iOS under "Licenses" (CLIENT-032), Android under "Licenses" (CLIENT-030) and Windows under "Licenses" (CLIENT-027). The other platforms MUST show it in the app; until they do, the file is still generated and checked in CI.

## CLIENT-020 Linux: `virtue` command

| Command                                                                      | Behavior                                                                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `virtue login [--email E] [--device-name N] [--server URL]`                  | CLIENT-004, CLIENT-034                                                                               |
| `virtue logout [--yes]`                                                      | CLIENT-005; prints "Logged out. Monitoring is disabled on this device until you run `virtue login`." |
| `virtue status [--full] [--advanced] [--json]`                               | CLIENT-006, CLIENT-007                                                                               |
| `virtue daemon`                                                              | runs the daemon and tray (used by systemd)                                                           |
| `virtue daemon start`                                                        | `systemctl --user start` the service and resume monitoring (CLIENT-011)                              |
| `virtue daemon stop [--yes]`                                                 | CLIENT-011                                                                                           |
| `virtue test-screenshot`                                                     | CLIENT-008                                                                                           |
| `virtue report-issue [--message M] [--contact-email E] [--yes]`              | CLIENT-016                                                                                           |
| `virtue dev upload-log` / `dev add-log [--risk R] [--title T] [--details D]` | queue a Developer log, sent now or with the next batch                                               |
| `virtue dev send --type T` (debug builds)                                    | queue any log type, or `all`                                                                         |

- Output SHOULD use color and bold headings when written to a terminal. It MUST NOT contain color codes when the stream is not a terminal, `NO_COLOR` is set to a non-empty value, or `TERM` is `dumb`.
- `--risk` MUST be a number from 0 to 1 and defaults to 0.5. `virtue --version` MUST print the build label.
- The login capture probe MUST report one of: Wayland capture working; Wayland capture failing, with advice to use X11 or a compositor that allows `grim`; X11 working; X11 failing, with advice to install ImageMagick or `maim`; or no graphical session, with advice to run `virtue login` inside the desktop session.
- `virtue status` MUST open with the headline (CLIENT-006). "Signed out", "Monitoring paused" and "Monitoring stopped" MUST be followed by the command that fixes them (`virtue login`, `virtue daemon start`, `virtue daemon start`). When signed out with the daemon not running, `virtue daemon start` MUST come before `virtue login`, since login needs the daemon. For "Monitoring paused" that line MUST read "Run `virtue daemon start` to resume monitoring.", since a pause is the user's choice rather than a fault.
- `virtue status` with no flags MUST show only the headline (CLIENT-006), the signed-in email, the age of the last screenshot ("None yet" when there is none), how many events are waiting to upload, how many recent errors there are, and a pointer to `--full`.
- `status --json` MUST output every field whatever the other flags, namely the CORE-010 fields plus `backend`, `service_name`, `service_active`, `state_dir`, `log_command`, and the older keys `logged_in`, `running` and `base_api_url`.

> OPEN: `virtue dev upload-log` always sends risk 1.0 but prints the `--risk` value it was given — should it honor `--risk` or stop accepting it?

## CLIENT-021 Linux: tray icon

- The daemon MUST show a tray icon titled "Virtue" when a StatusNotifier host is available, and MUST keep monitoring without it otherwise.
- The tooltip MUST read "<email> — nothing queued." or "<email> — <n> waiting to upload." followed by "Run 'virtue status' from a terminal for details." when signed in, "Monitoring paused. Run 'virtue daemon start' from a terminal to resume." when signed in and paused (CORE-033), and "Not signed in. Run 'virtue login' from a terminal." otherwise. It MUST refresh every 15 s.
- With no session bus it MUST check again every 5 s. If no tray host exists it MUST retry after 5 s, 10 s and 60 s, then give up until the daemon restarts. Other tray failures MUST retry every 30 s. Repeated identical failures SHOULD be logged at most every 10 minutes.

## CLIENT-022 Linux: service

- The user unit is `virtue.service` (`virtue-<instance>.service` for instance builds), running `/usr/bin/virtue daemon` after the graphical session and network are up. When neither `DISPLAY` nor `WAYLAND_DISPLAY` is set it MUST pick the first X11 socket, and it MUST use `~/.Xauthority` when `XAUTHORITY` is unset.
- The officially supported install is the `.deb` on Debian/Ubuntu-family distributions with systemd. It bundles Tesseract and its English data.
- The `.deb` MUST install the Linux notices file (CLIENT-038) at `/usr/share/doc/<package>/THIRD_PARTY_NOTICES.txt`, which is `/usr/share/doc/virtue/THIRD_PARTY_NOTICES.txt` for the default package.

## CLIENT-023 Linux: updates

- A system timer MUST run `/usr/lib/virtue/update-check.sh` as root 10 minutes after boot and then every 6 hours, with up to 30 minutes of random delay, catching up on missed runs.
- The installed channel MUST come from `/usr/lib/virtue/release-tag`: a tag ending in `-dev` follows the newest prerelease, any other tag the newest full release. Releases without a `.deb` for this architecture MUST be skipped.
- An update MUST be installed when the chosen release's build label differs from `/usr/lib/virtue/build-label`. The download MUST be a valid `.deb`; a dependency failure MUST fall back to `apt-get install -f -y`. Installing re-runs CLIENT-003's restart.
- Only one check MUST run at a time. A failed check exits non-zero and is retried at the next timer run.

## CLIENT-036 Linux: shell completion

- `virtue completions <shell>` MUST print a completion script for `bash`, `zsh` or `fish` on standard output. It MUST work with no daemon, config or sign-in, and the script MUST offer every `virtue` subcommand.
- The Debian package MUST install the generated scripts at `usr/share/bash-completion/completions/<binary>`, `usr/share/zsh/vendor-completions/_<binary>` and `usr/share/fish/vendor_completions.d/<binary>.fish`, using the installed binary's name so completion works after installing with no setup.

## CLIENT-024 macOS: app, menu bar and daemon

- The app is a menu bar app that opens its window at launch. The menu MUST offer Open Virtue; Log In when signed out; Test Screenshot when signed in; Check for Updates when updates are enabled; and Stop Monitoring and Quit, or Quit while signed out or paused (CLIENT-011).
- On launch the app MUST terminate any other running copy of itself before doing anything else.
- The app MUST poll the daemon every 2 s. It MUST report "Virtue background service stopped unexpectedly. Relaunch the Virtue app to continue monitoring." only after the daemon has read as stopped for 20 s, and MUST NOT report it within 30 s of launch or after the user chose to quit. A failure to start the agent MUST be shown as "Failed to start background service: <error>", under the sign-in form while signed out; a core initialization failure likewise.
- The window MUST have a toolbar with the V logo and "Virtue Initiative", together one link to the website, and an icon-only menu button labelled "Menu". The link, the back button and every button in the window MUST show the pointing-hand cursor on hover, and the link MUST also show a hover background. On a screen other than the main one, the toolbar MUST show a back button and the screen title as separate items. Where the system draws a background behind each toolbar item (macOS 26), the link and the title MUST NOT have one, so only the link's own hover background shows. Below it MUST be exactly one focus area chosen by the headline (CLIENT-006): the Screen Recording steps (CLIENT-025); the sign-in form (CLIENT-004); or a ring, the headline, one sentence and buttons. "Monitoring stopped" means the daemon reported stopped. Active and Starting MUST offer "Add Partners" (no partners), "Add More Partners" or, while the count is unknown, "Manage Partners", which open the Partners page on the website, and "Stop Monitoring & Quit", with the same confirmation as the menu bar. Needs attention MUST offer "Report an Issue" and "Stop Monitoring & Quit". Paused MUST say "Monitoring has been paused on this device since <time>." (or "Monitoring is paused on this device." when the core gives no time) and offer "Resume Monitoring" (CLIENT-011). Stopped MUST show the unexpected-stop message above and offer "Relaunch Virtue", which relaunches the app (and so restarts the daemon, CLIENT-010).
- The window menu MUST offer Test Screenshot (signed in only), Status Details, What Virtue Monitors, Report an Issue, Licenses, Check for Updates (when updates are enabled) and Sign Out (signed in only, with the CLIENT-005 confirmation), with the build label and, once a check has run, the update check line (CLIENT-026) at the bottom. It MUST NOT offer Pause or Stop. Status Details, What Virtue Monitors, Report an Issue and Licenses MUST replace the focus area with a back button. Licenses MUST show the whole notices file (CLIENT-038) as scrollable text the user can select, in a monospaced font. Instead of the partners link text in CLIENT-004, macOS MUST offer the partners button above.
- Status Details MUST open with a summary (dot, headline, one sentence; when Stopped, the sentence and the background service hint are the unexpected-stop message), then sections This Mac (Screen Recording, background service), Screenshots (last screenshot, waiting to upload), Account (logged in, and partners while logged in) and Problems (the latest recent error from the last 24 hours, or "None") of rows with a status dot, label and value, and a hint under a row only when the user must act. The sections MUST flow into two columns when the window is wide enough. Everything else in CLIENT-007 MUST sit in a collapsed Advanced section with the Reveal Logs button.
- The daemon executable is `Contents/MacOS/virtue-daemon` inside the app, run by the agent `org.virtueinitiative.virtue.daemon` (`~/Library/LaunchAgents/org.virtueinitiative.virtue.daemon.plist`). `virtue-daemon status` MUST print `logged_in`, `running`, `pending_request_count`, `device_id`, `capture_interval_seconds`, `batch_window_seconds`, `base_api_url` and `backend: screencapture`, one per line.

## CLIENT-025 macOS: Screen Recording permission

- The app MUST request Screen Recording at every launch where it is missing, before sign-in. macOS shows its own prompt only once per app.
- While it is missing, the window MUST show "Allow Screen Recording" in place of every other focus area, signed in or not, with Open System Settings (deep link to the Screen Recording pane) and the note "If macOS asks to quit and reopen Virtue, either choice works." It MUST NOT ask the user to restart Virtue. Test Screenshot MUST be disabled with the hint "Allow Screen Recording to use this feature".
- macOS answers each process only once, so a process's own check goes stale when the permission changes. While its main window is open, the app MUST re-check Screen Recording from a new process at every status poll and update the window when the permission is turned on or off. While the main window is closed it MUST still re-check at least every 30 s, so the menu bar's Test Screenshot follows the permission (CLIENT-008). A new process sees either change at once, so no restart is needed, though macOS's "Quit & Reopen" still works.
- For the same reason, the long-running daemon MUST check Screen Recording from a new process before each capture, so a grant removed while it runs is seen. Without the grant, `screencapture` returns only the desktop background, and that MUST NOT be uploaded as a screenshot: the attempt MUST fail as a capture failure (CLIENT-009). Only a clean denial from the check counts as no access. A check that fails to run, or does not answer within 5 s, MUST be logged with its cause; the daemon then falls back to its own answer, and the app keeps what it last showed.
- The bundle id `org.virtueinitiative.virtue.mac`, the daemon name `virtue-daemon` and the signing team MUST stay fixed so updates keep the grant.

## CLIENT-026 macOS: updates and replaced app

- With a feed URL baked in, the app MUST check `https://virtueinitiative.org/appcast.xml` at launch and every 6 hours, and MUST download, install and relaunch without asking. Check for Updates MUST run the same silent path. Dev builds MUST accept only `dev`-channel items; stable builds only untagged items.
- The daemon MUST keep running through the install; the relaunched app restarts it on the new binary (CLIENT-010), which leaves paused monitoring paused (CORE-033).
- If the app bundle is replaced on disk outside an update, the app MUST relaunch into the new version once two consecutive polls see the same new build label, and MUST NOT do so while an update is in progress.
- The update check line MUST report "Checking for updates…" (Check for Updates only), "No updates found.", "Update found; installing…" or "Update check failed: <error>", for scheduled checks too, and MUST NOT go blank afterwards.
- When a check started by Check for Updates, from either menu, finds no update, the app MUST show an alert "No updates found" / "This is the latest version of Virtue."; when it fails, an alert "Update check failed" with the error. When it finds an update, the app MUST install and relaunch as usual, and the relaunched app MUST then show "Virtue updated" / "Virtue is now on the latest version, <version>.", or "Update didn't install" / "Virtue couldn't install version <version>. It will try again at the next update check." when it is not running that version. Check for Updates MUST never end without one of these alerts. Scheduled checks MUST NOT show alerts.
- Check for Updates MUST be disabled while a check or install is already running.

## CLIENT-039 Expandable sections

Every expandable section in an app with a window or screen (such as "Advanced" on the sign-in form and in Status Details, or a step in Setup Steps) MUST look and behave the same way.

- The label MUST come first and the arrow after it, in the same color as the label.
- A collapsed section MUST show an arrow pointing right and an expanded one an arrow pointing down.
- Tapping or clicking the label, the arrow or the space between them MUST toggle the section.
- A screen reader MUST be told whether the section is expanded or collapsed, and MUST be able to toggle it.

## CLIENT-027 Windows: resident app, tray and window

- Only one instance MUST run. A second launch MUST hand off to the running instance, which shows its window unless the launch was quiet. A launch is quiet when it comes from the startup task or carries `--restarted-by-watchdog`, unless the update window flag is set (CLIENT-029).
- Closing the window MUST hide it to the tray. The tray menu MUST offer "Open", "Test screenshot" (signed in only), "Report an issue" and "Exit", and MUST report session logoff and system shutdown (CLIENT-012). Where no tray icon can be hosted, the tray MUST do nothing and have no window handle.
- The window MUST first open at 760×640 effective pixels scaled by the window's DPI (a non-positive DPI counts as 96), clamped to 90% of the monitor's work area and at least 1 pixel, and centered in that work area.
- Before the first status load the headline MUST be "Loading...". After that it follows CLIENT-006. A monitor that failed to start reads "Monitoring stopped". Each headline MUST come with one sentence: loading "Checking your sign-in status..."; signed out "Sign in to start monitoring on this device."; paused "Monitoring has been paused on this device since <time>.", or "Monitoring is paused on this device." when the core gives no time; stopped the monitor error, or "Monitoring is stopped on this device." without one; needs attention "Recent screenshot captures failed."; active "Virtue is capturing every screen. Last screenshot at <time>."; waiting "Virtue is getting ready. The first screenshot is taken within a few minutes."
- The window MUST draw its own title bar with the V logo and "Virtue Initiative", together one link to the website, beside the system caption buttons; the window title stays "Virtue". An icon-only button labelled "Menu" at the top right of Home MUST open the window menu. Below it MUST be exactly one focus area: the sign-in form (CLIENT-004) under "Sign in" while signed out, otherwise a ring, the headline, its sentence and buttons. Active and waiting MUST offer "Add partners" (no partners), "Add more partners" or, while the count is unknown, "Manage partners", which open the Partners page on the website, and "Stop monitoring" (CLIENT-011). Needs attention and stopped MUST offer "Report an issue" and "Stop monitoring". Paused MUST offer "Resume monitoring" (CLIENT-011) and "Report an issue". Instead of the partners link text in CLIENT-004, Windows MUST offer the partners button above.
- The window menu MUST offer "Test screenshot" (signed in only), "Status details", "What Virtue monitors", "Report an issue", "Licenses", "Check for updates" and "Sign out" (signed in only, with the CLIENT-005 confirmation), with the build line and the update check line (CLIENT-029) at the bottom. After Check for Updates the window MUST also show the check line as a toast, until a few seconds after the check finishes, and for at most 30 s while it is still checking. Status Details, What Virtue Monitors, Report an Issue and Licenses MUST replace the window content and show a back button and the screen title in place of the logo. Licenses MUST show the whole notices file (CLIENT-038) as scrollable, selectable, read-only text, and Back MUST return to Home. The tray's Report an Issue MUST open the window on Report an Issue. Leaving Report an Issue without sending MUST keep what was typed until the signed-in account changes; a new draft MUST start with the account email as the contact email. The Stop Monitoring and Sign Out confirmations MUST start with focus on Cancel, so Enter does not confirm them.
- Status Details MUST open with a summary (dot, headline, one sentence), then sections Screenshots (last screenshot, waiting to upload), Account (signed in, and partners while signed in) and Problems (the latest recent error, or "None") of rows with a status dot, label and value, and a hint under a row only when the user must act. The sections MUST flow into two columns when the window is wide enough. Everything else in CLIENT-007 MUST sit in a collapsed Advanced section with the "Open log folder" button.
- Tray tooltip, following the headline: "Virtue: loading status", "Virtue: sign in required", "Virtue: monitoring paused", "Virtue: monitoring stopped" or, for a stopped monitor with an error, "Virtue: <error>", "Virtue: monitoring needs attention", "Virtue: monitoring active", "Virtue: waiting for the first screenshot", with " (update ready)" appended while an update is staged.
- Before the first status load the app MUST show "Loading..." for signed in and account, and the state `loading`. Once loaded, the signed-in line MUST read "Yes" or "No" and the account line MUST show the email, "Signed in" when signed in without a known email, or "Not signed in" when signed out. A signed-in session whose monitor reports signed out MUST show `starting`. Signed out MUST clear the device id, error, queue count and last screenshot. The device id and email MUST fall back to the daemon's values, the email only while signed in. The email field MUST follow the account while signed in and keep what the user typed while signed out. Displayed states MUST show underscores as spaces. The build line is "Build <label> | Windows package <version>", or "Build <label>" without a package version ("Build unknown" before load).
- The app MUST refresh monitor state every 5 s without changing the signed-in state, and fully after each action. While an action runs, others MUST be ignored, except that Exit MUST wait for it to finish and then stop, and a progress message MUST be shown ("Signing in...", "Signing out...", "Taking screenshot in N seconds...", "Screenshot uploading...", "Sending report..."); a failure MUST be shown as the error text on the screen where the action started, and MUST stay until the user leaves that screen.
- Updating the sign-in form, which any view model change triggers, MUST NOT overwrite what the person is typing with an older value. A field MUST still show a value the app itself changes, such as the password cleared after sign-in (CLIENT-004).

## CLIENT-028 Windows: watchdog

- At every launch the app MUST register the per-user task `VirtueResidentWatchdog`, running every minute with least privilege, that starts the app with `--restarted-by-watchdog`. A launch while the app runs is a no-op through the single-instance hand-off.
- The task's action MUST run the app's executable directly, never a script or shell, so security software does not mistake it for malware. The started app is then the task's own process, so the task MUST have no run time limit, or Task Scheduler would stop the app when it is reached.
- The task's trigger MUST end 1 day after registration, and the task MUST ask Task Scheduler to delete it once expired. While running, the app MUST register the task again once 6 hours of wall-clock time have passed since it last did, counting time the PC was asleep, so it never expires while Virtue is installed and in use, and is gone within about a day of an uninstall (CLIENT-014).
- The task MUST launch the execution alias `%LOCALAPPDATA%\Microsoft\WindowsApps\virtue-initiative.exe` when it exists, falling back to the running executable, and MUST be skipped when neither is known.
- Exit MUST delete the task first. Updates MUST NOT delete it. Re-registering MUST replace the task in place, so a task from an older version is replaced by this form.

## CLIENT-029 Windows: Store updates

- The app MUST check the Store 4 hours after a successful check; after failures it MUST retry after 5 minutes, doubling up to 1 hour. A non-positive failure count counts as none. Check for Updates MUST trigger a check immediately, or report "Update already downloaded." when one is staged.
- The check line MUST report "Checking for updates...", "No updates found.", "Update found; downloading...", "Update downloaded.", "Update check failed." or "Update install did not complete; it will be retried.", and MUST NOT go blank afterwards.
- Downloads and installs MUST use the silent Store calls when allowed. An install that needs consent MUST show the window and retry interactively.
- Once an update is staged: with the window hidden and no action running (CLIENT-027), the app MUST install at once. With the window visible it MUST show "Virtue will restart to update in <countdown>" with "Restart now to update", and MUST hide the window to force the install 6 hours after staging, never while an action is running. Countdown: "<h>h <m>m" from one hour up, "<m>m" (at least 1) below, "any moment" at or past the deadline. Only one install MUST proceed at a time.
- The app MUST exit only after a successful install. Any other outcome MUST clear the staged update, notice, countdown, tooltip suffix and installing state, and leave the retry to the check loop.
- Before each install attempt the app MUST schedule the one-shot task `VirtueUpdateRelaunch` 15 s ahead: a time trigger with seconds precision and a 1-minute window, no user id, deleted 30 s after it expires, with no run time limit for the same reason as the watchdog (CLIENT-028), launching the CLIENT-028 path with `--restarted-by-watchdog`, with paths XML-escaped. It MUST be cancelled at launch, on Exit and after a failed install.
- "Restart now to update" MUST set `<base>\show-window-on-next-launch` (CLIENT-002, creating its folder) and show "Installing the update. Virtue will close and restart itself within a minute." The next launch MUST consume the flag exactly once and open the window. A failed install MUST also consume it.
- Developer shortcut: a file at `<base>\debug-stage-update` MUST be consumed (read, then deleted) within about 5 s and stage a simulated update that installs without the Store. Its content MAY set the deferral cap as `<n>s`, `<n>m`, `<n>h` or a bare number of minutes, case-insensitive and trimmed. Empty, non-positive or unknown content stages with the normal cap.

## CLIENT-030 Android: Accessibility and background services

- The Accessibility service "Virtue Screen Monitor" is the capture permission and MUST run the daemon loop while connected, paused or not, so a pause is uploaded and status keeps working (CORE-033). Turning it off in Android's settings MUST stop the loop. While the app is running and signed in, and not paused, the app MUST first record a user stop (CORE-011, source `accessibility_off`) so partners hear at once, and turning it back on MUST resume that stop with the matching `user_start` (CORE-022). It MUST NOT resume a stop from "Pause monitoring": only "Resume monitoring" does. The app MUST do this only when Android's list of enabled accessibility services (`Settings.Secure`) no longer holds the service, so a short disconnect that leaves the setting on (a service rebind, a `uiautomator` dump) records nothing.
- The setup guide MUST match the running Android version. On Android 13+ it MUST add the "Allow restricted settings" steps for apps installed from a downloaded file, and on Android 13 and 14 also when the first launch was such an install (an in-app update, which builds up to 0.1.10 made, does not lift the block there).
- The persistent notification (channel "Virtue monitoring") MUST be shown while signed in, starting as soon as sign-in succeeds, not at the next keep-alive run. When notifications are allowed only after sign-in, it MUST appear by the time the user returns to the app, even if Android had stopped it meanwhile. Opening the app or the keep-alive run MUST NOT bring back a notification the user dismissed. It MUST read "Monitoring active" while the Accessibility service is connected and monitoring is not paused, "Monitoring paused" while it is paused, and otherwise "Monitoring stopped" with "Accessibility is off. Tap to turn it on.", and tapping it then MUST open Android's Accessibility settings (the app instead, until the disclosure is accepted, CLIENT-037). It MUST follow the service connecting and disconnecting; on connecting, it MUST be refreshed once the loop has applied the queued resume below (after its first tick), so it does not keep reading "Monitoring paused" for an `accessibility_off` stop that has ended. If Android refuses to start it, monitoring MUST continue without it.
- Restarting the loop MUST resume only an `accessibility_off` stop, and MUST queue that resume (`queue_note_user_start`, CORE-022) rather than wait for it. It MUST wait up to 15 s for a previous loop to finish stopping.
- Home MUST show a top app bar with the V logo and "Virtue Initiative" (together one link to the website) and an overflow menu labelled "More options", and below it exactly one focus area chosen by the headline state:
  - Accessibility is off: the setup guide with all its steps on one page, under the title "Turn on Accessibility" and the intro. The first step MUST always be "Allow permissions": it says why Virtue wants notifications (the persistent "Monitoring active" notification, which MUST be allowed before sign-in) and unrestricted battery use (so Android does not stop Virtue in the background), and its "Request permissions" button asks for the notification permission and then for the battery exemption. When Android can no longer show the notification prompt, the button MUST ask for the battery exemption if that is still missing and otherwise open the app's notification settings, so it never does nothing. Once both are granted the button MUST read "Permissions allowed" and be disabled. The guide MUST be shown to a signed-in user whose service was turned off, and Resume MUST show it instead of asking when Accessibility is off;
  - signed out with notifications off (Accessibility on): the title "Allow notifications", a sentence saying notifications must be allowed before signing in, and an "Allow notifications" button that asks for the notification permission, or opens the app's notification settings when Android can no longer show the prompt. The sign-in form MUST NOT be shown until notifications are allowed;
  - signed out (Accessibility and notifications on): the sign-in form (CLIENT-004), whose password field has a show and hide control;
  - active, waiting, needs attention or paused: a ring, the headline, one sentence and buttons. Active, waiting and needs attention MUST offer "Add partners" (no partners) or "Add more partners", which open the Partners page on the website, and "Pause monitoring", which MUST ask for confirmation first. Needs attention MUST also offer "Report an issue". Paused MUST offer "Resume monitoring".
- The overflow menu MUST list "Setup steps", "Status details", "What Virtue monitors", "Report an issue", "Licenses" and, only when signed in, "Delete account" (CLIENT-037) and "Sign out" (which MUST ask for confirmation, then stop the loop and remove the persistent notification, and MUST also work while paused or with Accessibility off, by running the loop just long enough to log out), with the build label as a last item that cannot be selected. Each item except "Delete account" and "Sign out" MUST open a full screen with a back arrow, and Back MUST return to Home. Setup Steps MUST list all steps of the guide. Licenses MUST show the whole notices file (CLIENT-038) as text the user can select.
- Status Details MUST open with a summary (state, headline, one sentence), then sections Account, Android, Screenshots and Problems of rows with a status dot, label and value, and a hint only when the user must act. The Android section MUST show Accessibility, Notifications and Battery; Notifications off and a restricted battery setting MUST be shown as a warning, not as an error. Everything else in CLIENT-007 MUST sit in a collapsed Advanced section with the "Open log file" and "Take test screenshot" buttons. Problems MUST show the newest recent error, as a warning for 24 hours and as neutral after that, since a past error needs no action. Advanced MUST list every recent error.
- Recreating the activity (rotation, dark mode, font scale) MUST keep the current screen and everything typed, and MUST NOT allow a second sign-in, test screenshot or report while one is running. The password MUST NOT be written to the saved instance state.

## CLIENT-041 Android: protected screens

Android draws a window that blocks screenshots (`FLAG_SECURE`) as black in a screenshot of the whole screen, and reports success. So on Android 14 and later the app MUST check, with each screenshot, which windows on the screen block screenshots. It asks Android for the windows on the screen, and then for a screenshot of a single window, which Android refuses for a window that blocks them (`ERROR_TAKE_SCREENSHOT_SECURE_WINDOW`). It MUST report a protected screen (CORE-038) in place of the picture:

- as a web browser, when any app window on the screen that blocks screenshots belongs to a web browser, however much of the screen it fills;
- otherwise as another app, when at least 60% of the picture is exactly black and any window on the screen blocks screenshots. Below 60% the app MUST upload the picture with its black area, so that a small protected window can't hide the rest of the screen.

A web browser is an app that offers to open every `http` and every `https` link (`ACTION_VIEW` with `CATEGORY_BROWSABLE`), whichever app is the default. An app that opens only the links of its own site is not one.

When either is found, the app MUST wait 8 seconds and check again with a new screenshot, and MUST report whatever that second one finds, whether a picture or a protected screen. Android's own PIN prompt is a protected window too, and it is usually gone by then. If the screen is off or the lock screen is showing after the wait, the app MUST NOT take the second screenshot and MUST report that there is nothing to capture (CORE-003), which is not a failure. The same applies when the Accessibility service is destroyed during the wait, which MUST end the wait at once.

A capture that came due during the wait follows it at once, and Android refuses a screenshot too soon after another (`ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT`). The app MUST then try again a second later, so that this does not count as a failure (CORE-006).

In every other case, including while the lock screen is showing and when the check fails or does not answer in time, the app MUST upload the picture as usual. It MUST NOT report a protected screen on a guess.

The check needs the Accessibility capability to retrieve window content. The app MUST ask for it only on Android 14 and later, and MUST NOT check before the user accepts a disclosure that describes it (CLIENT-037). It MUST read only each window's id and type, its app's package name and whether it blocks screenshots, and MUST NOT read, log, store or send any text, title, address or other content of a window. The package name MUST NOT be logged, stored or sent. On Android 14 and later the What Virtue monitors page MUST say that partners are alerted when a web browser blocks screenshots, that another app that does leaves an entry without an alert, and that neither names the app. Before Android 14 the check does not exist, and the black picture is uploaded.

## CLIENT-032 iOS: Safari extension

- Monitoring covers Safari only: the extension "Virtue Safari Capture" captures the visible tab, and the daemon in the extension takes screenshots from those frames (CORE-015). Tamper detection is disabled (CORE-002, CORE-019).
- The headline follows CLIENT-006. Paused means the monitoring switch is off or the core reports monitoring stopped (CORE-033). Setup is not finished while the extension is not known to be on (a message from it or an "on" report from the check page counts, and a captured page is not required). Safari permission is needed when All Websites or Private Browsing is known to be denied. The headline MUST NOT depend on whether Safari is open. Waiting and needs attention use the active focus area, and needs attention also offers "Report an Issue".
- Check Extension MUST open a check page in Safari, which reports back with `virtueinitiative://check-extension?extension=on|off&all_sites=0|1&private=0|1`. Missing flags keep their last values. Any extension message after the check started also counts as on.
- The app MUST read the CORE-010 status from the state file each time, not from its own daemon, since the extension's daemon updates that file from another process. So a new announcement (CLIENT-033) or screenshot shows without restarting the app.
- A message from the extension that it has no web page to capture (a `ping`) MUST only mark capture unavailable, which the core skips quietly (CORE-003). It MUST NOT replace a failure: after a capture error, an unusable frame or a missing permission, capture MUST stay failed until a fresh frame arrives.
- Status Details MUST show the extension's last check-in, which counts as stale after 10 s, its last frame, last page, last error and daemon state.
- Pause MUST record CORE-011 and turn the switch off; capture stops at the extension's next message. Resume MUST record CORE-022 and turn it on. Signing in MUST turn it on. Opening the app MUST NOT resume monitoring (CORE-033).
- The Open Settings button MUST, on iOS 26.2 and later, open Safari's settings for the Virtue extension directly (`SFSafariSettings.openExtensionsSettings`), and otherwise, or if that fails, open Settings with `openSettingsURLString`. Where Settings lands varies by iOS version (Virtue's own page, or the Apps list), so the step text MUST be right wherever it lands.
- Home MUST show a one-line header (the V logo and "Virtue Initiative", together one link to the website) with an icon-only menu button labelled "Menu", and below it exactly one focus area chosen by the headline state:
  - signed out: the sign-in form (CLIENT-004) with "Email is required" or "Password is required" when a field is empty;
  - setup not finished or Safari permission needed: one setup step at a time, starting at the first step not done, with the step number, headline, "Step N of 5", a progress bar, and Back and Next buttons;
  - active or paused: a ring, the headline, one sentence and buttons. Active MUST offer "Add Partners" (no partners), "Add More Partners" or, while the count is unknown, "Manage Partners", which open the Partners page on the website; "Pause Monitoring", which MUST ask for confirmation first; and "Check Extension". Paused MUST offer "Resume Monitoring".
- The menu MUST open a pushed screen listing Setup Steps, Status Details, What Virtue Monitors, Report an Issue, Licenses and, only when signed in, Delete Account (a link to the web app's Settings page, CLIENT-034) and Sign Out (which MUST ask for confirmation), with the build label at the bottom. Pause MUST NOT be in the menu. Setup Steps MUST list all five steps, each expandable. Licenses MUST push a screen with a back button that shows the whole notices file (CLIENT-038) as scrollable text the user can select, in a monospaced font.
- Status Details MUST open with a summary (state, headline, one sentence), then sections Account, Safari, Screenshots and Problems of rows with a status dot, label and value, and an optional hint under a row. Everything else in CLIENT-007 and the Safari extension fields above MUST sit in a collapsed Advanced section with the Capture Next Safari Page button.
- Status Details MUST show "Unknown" for partners (instead of `<unknown>`, CLIENT-007) when the count is absent, and a neutral "Unknown" row for waiting uploads, last screenshot and problems while the core status is unavailable. The row for access MUST agree with Setup Steps. Last upload MUST use local time with a relative age. Problems MUST show the newest recent error, as a warning for 24 hours and as neutral after that. Advanced MUST list every recent error with its time, context and message, and the latest progress or failure message from the app.
- Sign In MUST first ask for consent to monitoring in an alert, "Allow Virtue to monitor Safari?", that describes what is captured and who can see it, and MUST sign in only after "Agree and Sign In". Home MUST end with links to the Privacy Policy and Terms of Use, signed in or not.
- Where Apple's age assurance applies (iOS 26.2 and later), the app MUST check the age range Apple shares before showing Home, and MUST show a gate in its place when the person is under 13 (signing out if signed in), declines to share, or a significant change still needs a parent's approval or the person's acknowledgment. The age range MUST NOT be stored or sent. When the check can't run, the app MUST let the person in. Signing in to the Virtue Initiative server MUST send the App Store app transaction ID (CORE-008, API-035). Signing in to a self-hosted server MUST NOT send it, because only the Virtue Initiative server receives Apple's notifications.
- A failed Pause or Resume MUST show its error on Home. Signing out MUST return to Home only after it finishes.
- Instead of the partners link text in CLIENT-004, iOS Home MUST offer the partners button above only while active.
- After a successful Report an Issue (CLIENT-016), iOS MUST show "Thanks, your report was sent to the Virtue Initiative team." with a comma in place of the dash. The setup wizard MUST keep following the first unfinished step as it changes and MUST NOT go back to step 1 (signing in). Changing step MUST scroll Home back to the top.

## CLIENT-033 Announcements

Every GUI MUST show the CORE-010 `announcement`, when there is one, on its status screen (the one that says monitoring is active or paused) below its main actions, and MUST show nothing in its place when there is none. Its `message` MUST be shown in full. When it has a `url`, clicking or tapping the message MUST open the url in the default browser.

- `info` MUST look like a small link (or small secondary text when there is no `url`), with no background.
- `warning` MUST have an orange background and `urgent` a red one, each with text that stays readable on it in light and dark mode.
- The announcement MUST update when the app next reads status, with no restart.
- Linux `virtue status` MUST print the message on the line after its headline, with `Note:` before an `info` message and `Important:` before a `warning` or `urgent` one, followed by the url on its own line.

## CLIENT-034 Choosing a server

The sign-in form MUST have an "Advanced" section holding one text box, "Custom server URL", so most users never see it. The section MUST start collapsed unless a custom server was remembered, and then MUST start open with the box filled. Collapsing the section MUST clear the box, so a hidden value never applies. A box that is empty or only whitespace means the build's default server, and CORE-008 gets no `server`. Otherwise the text, without surrounding whitespace, MUST be passed to CORE-008 as `server`. A failure to resolve it (CORE-028) MUST show the core's message (CLIENT-004), never a "check your email and password" message, because the email and password were never sent.

- The server MUST be chosen only while signed out, as part of signing in. A signed-in app MUST NOT offer a way to change it other than signing out (CLIENT-005), so moving a device to another server deactivates it and may alert partners like any sign-out.
- An app with a sign-in form SHOULD remember the custom server last signed in to, and offer it at the next sign-in.
- While the box holds more than whitespace, the sign-up link (CLIENT-004) MUST be hidden, since accounts on that server are made on its own website.
- When the status has a `web_app_url` (CORE-010), every link into the web app (the partners link, CLIENT-004 and CLIENT-032) MUST use it in place of `https://app.virtueinitiative.org`. A report sent with Report an Issue (CLIENT-016) MUST go to the server the device is signed in to.
- Status Details shows the server as the API URL (CLIENT-007).
- Linux: `virtue login --server <url>` signs in to a self-hosted server; without `--server` it uses the default. An empty `--server` MUST fail before any prompt or request with "Server address is required". There is no prompt for the server.

## CLIENT-035 Capitalization

Labels MUST follow the platform's own convention, and sentence case where it has none.

- Android and Windows: buttons, menu items, dialog titles and screen titles MUST use sentence case ("Pause monitoring", "Report an issue").
- macOS and iOS: buttons and menu items MUST use title case ("Pause Monitoring"). An alert title MUST use title case when it is a label ("Report Sent") and sentence case when it reads as a sentence ("Sign out?", "Update check failed").
- Every platform: headlines, status text, field labels and hints MUST use sentence case. Names of OS settings, such as Accessibility or Screen Recording, keep the OS's capitalization.
- Elsewhere in this spec a feature is named in title case (Status Details, Report an Issue). The label the user sees follows this section.

## CLIENT-037 Android: disclosure, Google Play rules and updates

There is one Android build, and it MUST meet Google Play's rules whether it comes from Google Play or is sideloaded from the APK on GitHub Releases.

- Until the user accepts it, the app MUST show a disclosure in place of the setup guide (Home and Setup Steps). It MUST say what the Accessibility permission is used for, what leaves the device and who can see it, what is not collected, and how to turn it off. It MUST name each type of data collected through the AccessibilityService API that is declared in Play Console, in Google's words (such as "other user-generated content"), and say that collection goes on while the app is closed or not in use. It MUST end in "Agree" and "No thanks". "No thanks" MUST say that nothing is being collected and offer "Review again". Acceptance MUST be remembered. When an update uses the permission for something new, the app MUST NOT do so until the user accepts the new disclosure. To a user whose service is already on, Home MUST show that disclosure once each time the app starts, until it is accepted. "No thanks" MUST then return to Home, with screenshots going on as before.
- On Android 14 and later, the app MUST also post one notification about a new disclosure when the Accessibility service connects, the user is signed in and the disclosure is not accepted. It MUST use the "Virtue monitoring" channel, say what the new check does and that nothing changes until the user agrees, and open the disclosure when tapped. It can show on a lock screen, so it MUST NOT mention partners or private browsing. It MUST be posted once for each new disclosure, so not again after a restart, a dismissal, a tap or "No thanks". Answering the disclosure or signing out MUST remove it. While Android would not show it, the app MUST NOT count it as posted, and MUST go on without it.
- "Delete account" MUST open the Settings page of the web app of the server signed in to (CLIENT-034).
- The app MUST NOT update itself. Google Play updates the installs it made, and a sideloaded install is updated by installing a newer APK over it.
- Builds up to 0.1.10 updated themselves. After one is replaced, the app MUST delete its downloaded APK, notification and scheduled checks. Those installs find the new version through the feed in LAND-012.
- The app MUST NOT request `REQUEST_INSTALL_PACKAGES` or `UPDATE_PACKAGES_WITHOUT_USER_ACTION`.
- "Request permissions" MUST ask for the battery optimization exemption with Android's own dialog (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, which Google Play allows for an app that stops working when Android puts it to sleep), and MUST open the battery optimization list only when that dialog can't be shown. The step MUST say what to choose in either.
- The manifest MUST declare `isMonitoringTool` = `other`.
