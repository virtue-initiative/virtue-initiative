# Tamper detection

How the core notices that monitoring was interrupted, and what it can't notice. The exact rules
are in `SPEC.md`; this page explains how they fit together. Implementation:
`client/core/src/module/lifecycle.rs`, `client/core/src/module/capture_availability.rs` and
`client/core/src/clock.rs`.

## Late wakeups (CORE-002)

The core schedules every wakeup, so it knows when it should next be running. Each tick compares
the actual time to the time it was scheduled for and appends the difference to an array of the
last 10 wakeups (`LifecycleState.late_wakeups`). A gap is excused, and left out of the array,
when:

- the wakeup is within 2 minutes of a system login, or was scheduled within 2 minutes of a
  system logout, and neither of those two signals contradicts the other;
- a suspend accounts for essentially the whole gap. The core detects a suspend by comparing the
  boot clock, which counts time suspended, with a clock that doesn't. Suspend evidence can
  excuse a gap by itself, and it never blocks a login or logout excuse;
- monitoring was stopped from the app and has not been resumed (see below).

An alert (`UploadKind::ScreenshotMissed`, `HIGH_RISK_LIFECYCLE_ALERT`) fires when a single entry
exceeds 2 minutes, or when the non-negative entries add up to more than 5 minutes. The array is
cleared after each alert.

## Other signals

- **Stopping monitoring from the app** (`Daemon::note_user_stop`, reached over IPC as
  `NoteUserStop` on Linux and macOS) sends a `UserStop` event at `EXTRA_HIGH_RISK` straight away
  (CORE-011) and stops monitoring (CORE-033). The stop is saved in the state file
  (`LifecycleState.monitoring_stopped`, with its time and source), so it lasts through restarts,
  updates and reboots until the user resumes (`note_user_start`, which sends `UserStart`), signs
  in or signs out. A stopped daemon keeps running but captures nothing, sends no heartbeat and
  runs none of the checks on this page, so nothing it does while stopped is reported a second
  time. It still uploads what is queued, above all the `UserStop` itself. A plain kill or
  termination signal ends nothing and excuses nothing.
- **Repeated restarts** (CORE-019): 20 daemon restarts within 10 minutes send a
  `repeated_restarts` event, at most once every 30 minutes. This catches a daemon that is killed
  and restarted faster than the late-wakeup check can see. Restarts while monitoring is stopped
  are not counted.
- **Capture failures** (CORE-006): five failed screenshots within 30 minutes send a
  `capture_failed` event at 80% risk, which is what a revoked screen-recording permission
  looks like.
- **Protected screens** (CORE-038): on Android 14 and later, a web browser that blocks
  screenshots, as private browsing does, sends a `protected_screen` event at
  `EXTRA_HIGH_RISK`. Later captures in the same stretch send it at 0% risk, until a capture
  succeeds at least 10 minutes after the last protected one. Any other app that blocks them,
  such as a banking app, sends it at 0% risk every time.
- **Clock changes** (CORE-027): the core keeps its own clock from the server's `Date` header,
  carried forward on the boot clock, so setting the system clock changes nothing it records.
  When a server response shows the core's clock was more than 5 minutes off, it sends an
  `alert` event saying by how much. That is what catches a restart hidden by setting the clock
  back.

The lifecycle events and their risk:

| Event               | Risk                                        | When                                                |
| ------------------- | ------------------------------------------- | --------------------------------------------------- |
| `system_login`      | 0.0 (informational)                         | The last known system login time changed.           |
| `system_logout`     | 0.0 (informational)                         | The last known system logout time changed.          |
| `screenshot_missed` | `HIGH_RISK_LIFECYCLE_ALERT` (0.8, batched)  | Late wakeups crossed the thresholds above.          |
| `repeated_restarts` | `EXTRA_HIGH_RISK` (0.9, immediate, emailed) | 20 starts within 10 minutes (at most every 30 min). |
| `user_stop`         | `EXTRA_HIGH_RISK` (0.9, immediate, emailed) | The user stopped monitoring from the app.           |
| `user_start`        | 0.0 (informational)                         | The user resumed monitoring.                        |

`HIGH_RISK_LIFECYCLE_ALERT` sits just below `EXTRA_HIGH_RISK` on purpose: the upload module sends
anything at or above `EXTRA_HIGH_RISK` straight away and emails it, so alerts that aren't urgent
ride the normal batch. Of the lifecycle events, only `user_stop` and `repeated_restarts` are sent at
`EXTRA_HIGH_RISK`. Login and logout times come from `LifecycleHooks`
(`client/core/src/platform.rs`), implemented per platform; Android has no logout time.

iOS turns off the late-wakeup, restart and clock checks (`lifecycle_enabled()` is `false`). Its
monitoring runs in a Safari extension that the OS suspends without notice, so every gap looks
the same and none of them means tampering. Stopping from the app and capture failures are
still reported there.

## Known limits

These are accepted under the current threat model (see the non-goals in `docs/overview.md`):

- **Quitting and never restarting** produces no next tick, so the core can't report it. Partners
  see it as a device that stops sending logs: it shows as offline, and their digest names it.
- **A long stop** is reported once, by the `user_stop` email. After that a stopped device sends
  nothing, not even a heartbeat, so partners see it the same way: offline, with its missing days
  named in the digest.
- **Signing out offline** is reported only once the core runs with a connection again (CORE-039).
  Until then partners see the device as offline. On Android and iOS that can take until the app is
  next opened after its process ended, because nothing runs while signed out. The server records
  the time it heard of the sign-out, not the time it happened.
- **Uninstalling** sends nothing, for the same reason.
- **Client-stored state is only lightly protected.** The core encrypts `event_state.json` with a
  key built into the binary (CORE-034), so a quick edit with a text editor fails. Someone who
  reads the source can still forge the file and hide a gap, and the core makes no attempt to
  detect that. A file that won't decrypt is not reported as tampering: the client signs out.
- **A late wakeup has no cause attached.** Apart from the excuses above, a crash, a slow boot and
  a force-kill before logout all look the same: a gap against the schedule.
