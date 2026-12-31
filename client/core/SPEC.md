# Virtue Core

## CORE-001 Overview

The core MUST be structured around a single daemon loop. It's primary goal is to take screenshots (using the platform hooks), while detecting if a screenshot was missed for any reason.

The loop SHOULD be like this

```
loop(persisted state):
  state = check lifecycle(state)
  state = take screenshot(state)

  if late_wakeups.max() > 1000*60*2 OR late_wakeups.sum() > 1000*60*5:
    upload alert

  take screenshot
  process screenshot
  upload screenshot

  pick wakeup time
  return persisted state
  sleep until next time
```

## CORE-020 Wakeup scheduling

The wakeup time picked at the end of a tick MUST be the earliest time at which scheduled work can make progress: the next screenshot draw, the next heartbeat, the pending batch becoming eligible to upload (its batch interval elapsing, or immediately when it is otherwise ready to send, e.g. a forced flush), a batch retry backoff expiring, or the next DNS filter check (CORE-029). Pending work that is held by a condition no timer can clear (e.g. uploads held while the screen is locked, or no device credentials or settings) MUST NOT pull the wakeup time earlier; it waits for the next wakeup or client request instead.

The loop MUST NOT run a tick before the wakeup time unless a client request was applied. It MAY wake before the wakeup time (e.g. to bound how far a platform timer can drift across a system suspend), but MUST then go back to waiting without running a tick.

## CORE-027 Time

The daemon MUST take every time it records, schedules or compares from its own clock, not from the system clock, so changing the system clock while the daemon runs changes nothing.

Its clock MUST be the server's time, read from the `Date` header of each API response and carried forward on the boot clock (CLIENT-018), which counts time spent suspended and which setting the system clock does not move. Before the first response since the daemon started, it MUST start from the system clock, but no earlier than the persisted last tick's time. A restart hidden by setting the system clock back is then caught by the correction alert below once the server is reached.

When a response's time is more than 2 seconds from the daemon's clock, the daemon MUST move its clock to the response's time. It MUST move the next wakeup time, and every persisted time that later work is scheduled or measured from, by the same amount, so the correction neither holds off nor brings forward scheduled work. Events already recorded MUST keep their times. A correction made while the daemon starts, before it has recorded anything, MUST NOT move anything.

Any other correction of more than 5 minutes MUST send an `alert` event (risk 80%) saying how far the clock was off. It MUST NOT be sent where `lifecycle_enabled` is false (CORE-002) or while monitoring is stopped (CORE-033).

## CORE-002 Tamper detection

It SHOULD do tamper detection by comparing the current time to the expected wakeup time. The difference SHOULD be added to the late wakeups array unless the gap is explained by a legitimate session transition, checked from both ends:

- login evidence: the current time is within 2 minutes of the last system login
- logout evidence: the expected wakeup time was within 2 minutes of the last system logout

Each piece of evidence is either unavailable (the platform hook returned nothing), supporting (within its 2-minute window), or contradicting (available but outside the window). A timestamp outside its window is contradicting only when the other timestamp is supporting; on its own, or beside another out-of-window timestamp, it is just a stale record (e.g. a login from days ago) and counts as unavailable. The gap MUST be excused (skipped, not added to the late wakeups array) only if at least one piece of evidence is supporting and neither piece is contradicting. A single contradicting signal MUST block the excuse even if the other signal is supporting — this is what keeps a daemon that was killed well before an eventual reboot (stale expected-wakeup vs. the reboot's logout) or one that isn't restarted until long after the surrounding login (e.g. autostart disabled) from riding a login/logout event it wasn't actually bracketed by.

A third piece of evidence — suspend evidence — MUST also be considered, to excuse a gap caused by the system being suspended rather than by tampering. It is computed by comparing the elapsed time on the boot clock (CLIENT-018) since the previous tick against the elapsed time on a clock that does not advance while the system is suspended, over that same span; a shortfall reveals how much of the span the system spent suspended. It MUST NOT be computed when either clock reads lower than at the previous tick, since the span then crossed a reboot. Unlike login/logout evidence, suspend evidence MUST only ever support an excuse, never contradict one — it MUST NOT be able to block a login/logout-supported excuse. It MUST support the excuse only when the detected suspended duration accounts for essentially the whole gap (allowing a small amount of slack for wake-up scheduling jitter); a gap only partially covered by a brief suspend (e.g. a killed process whose downtime happens to also span a real suspend) MUST NOT be excused by this evidence.

The late wakeups array SHOULD track the last 10 wakeups. If a single late wakeup is greater than 2 minutes or the sum (of the non-negative values) is greater than 5 minutes we SHOULD alert.

The late wakeups array MUST be cleared after an alert is sent (to prevent duplicates).

The late wakeup event SHOULD be called "screenshot_missed".

Login and logout times MUST be compared with the daemon's clock as the platform reports them, not adjusted for how far the system clock is off, so setting the system clock cannot make one look near.

Tamper detection MUST be skipped, recording nothing, on a platform whose hooks report `lifecycle_enabled` as false (iOS, which has no boot or session signal to compare against).

A user stop MUST excuse the gap it causes, so the stopped time isn't also reported as tampering on top of the user-stop alert: while monitoring is stopped (CORE-033) the lateness check MUST be skipped, recording nothing, and resuming MUST start the schedule afresh, so the first tick after it has no wakeup to be late for. A gap MUST NOT be excused this way merely because the process exited cleanly (e.g. a caught termination signal), and a restart MUST NOT end a stop: only an actual user stop excuses a gap, since anything broader would let simply killing the process defeat tamper detection.

## CORE-033 Stopped monitoring

A user stop (CORE-011) stops monitoring until the user resumes it. The daemon MUST persist that monitoring is stopped, when the stop began and the stop's `source` with the rest of its state (CORE-016), so that restarting the process, an update or a reboot leaves monitoring stopped.

While monitoring is stopped the daemon MUST NOT capture screenshots, a forced capture (CORE-021) included, and MUST NOT send heartbeats (CORE-006), report system login or logout times (CORE-006), count capture failures (CORE-006), run DNS filter checks (CORE-029), run tamper detection (CORE-002), record restarts (CORE-019) or send the clock-correction alert (CORE-027). The next screenshot draw, heartbeat and DNS filter check MUST NOT pull the wakeup time earlier then (CORE-020). It MUST still upload what is queued, the `user_stop` itself above all, refresh device settings, keep its clock (CORE-027) and serve every client request (CORE-007). A stopped daemon MUST keep running and wait for requests rather than exit on its own, so a service manager doesn't restart it over and over. A platform MAY still stop it, as macOS Quit and Windows Exit do (CLIENT-011); what is still queued then goes out at the next start.

Only `note_user_start` (CORE-022), `login` (CORE-008) and `logout` (CORE-009) MAY end a stop. Constructing the daemon, starting the process or starting its loop again MUST NOT end one, and the core MUST NOT call `note_user_start` itself. A `note_user_stop` while monitoring is already stopped MUST change nothing and send nothing, so the stop keeps its first time and source.

A state file from a client before this section (state version 1) can hold a stop with no `source`. The upgrade step from version 1 to 2 (CORE-016) MUST keep such a stop and give it the source `legacy_stop`, so an upgrade never resumes monitoring on its own and the stop then ends like any other: by `note_user_start`, `login` or `logout`, but not by a resume limited to another source (CORE-022).

## CORE-003 Screenshots

Screenshots MUST be captured randomly (i.e. every second there is the same chance as any other second) about every 5 minutes, or more often after a high rating (CORE-037). The first screenshot after login MUST be taken on the next tick. Nothing is captured while logged out.

A capture that comes due while the screen is locked or a screensaver is active MUST be skipped: the daemon MUST send a `screenshot_skipped` event (reason `locked_or_screensaver`, BATCH-003) and draw the next capture time as usual.

A capture that has not materially changed from the last uploaded frame MUST NOT be uploaded; the daemon MUST send a `screenshot_skipped` event (reason `static_screen`) instead. The comparison MUST be against the last uploaded frame, not the previous capture, so that gradual change eventually counts. A broad change, even a low-contrast one such as a terminal filling with text, and a change concentrated in one region, such as a video, MUST count as changed. A few isolated cells changing, such as a clock, MUST NOT. The grid compared MUST scale with the screen size, and a change of screen size MUST count as changed.

A capture that comes due when the platform has nothing to capture, such as iOS when Safari has no web page open, MUST be skipped quietly: nothing is uploaded, no `screenshot_skipped` event is sent, and it is neither a failure for CORE-006 nor retained as an error (CORE-018). The platform signals this with `CoreError::NothingToCapture`. A platform MUST still report a real failure, such as a missing permission, as a failure.

A capture or image processing failure MUST NOT be uploaded as a screenshot. A panic anywhere in capture or processing MUST be caught and treated as the same kind of failure, so a crash loop still reaches partners as Capture Failed. It MUST be retained as in CORE-018 and counted towards CORE-006's `capture_failed` event.

### CORE-038 Protected screens

An app can block screenshots of its windows, and a platform can then return a black picture as a successful capture. A platform that can tell this has happened signals it with `CoreError::ProtectedScreen` in place of a picture, and says whether the app is a web browser (CLIENT-041).

The daemon MUST then send a `protected_screen` event and MUST NOT upload a picture or send a `screenshot_skipped` event for that capture. The capture MUST NOT count as a failure (CORE-006), and MUST NOT count as a success either.

When the app is not a web browser, such as a banking app, the event MUST have risk 0%, so that no partner is emailed. It MUST NOT start, extend or end a stretch.

When the app is a web browser, the first `protected_screen` event of a stretch MUST have risk 90%, so that partners are emailed at once (CORE-005). Every later one in the same stretch MUST have risk 0%, so that partners can see how long it lasted without another email. A stretch MUST end only when a capture succeeds at least 10 minutes after the stretch's last protected capture, or when the device logs out (CORE-009). A capture of an unchanged screen counts as a success here. A capture that succeeds sooner is handled as usual and MUST NOT end the stretch, since a dialog or the notification shade can briefly cover a protected screen. If the clock reads earlier than the last protected capture, any capture that succeeds MUST end the stretch, so that a clock change can't silence alerts for good. A locked screen, a capture with nothing to capture, a failed capture, a stop (CORE-033) and a restart MUST NOT end it, so none of them brings a second alert or hides that the stretch goes on. A forced capture (CORE-021) follows the same rules.

The entry in `notifications` (API-038) MUST carry a title and details that say a web browser blocked screenshots. No text sent for a protected screen may name the app or say that the user did something wrong, since a browser can also block screenshots of a password or payment screen, and nothing tells that apart from private browsing.

### CORE-004 Content detection

Screenshots SHOULD be processed with the content detection logic.

Screenshots SHOULD first be filtered based on a skin tone detector. If it rates it above a threashold, it SHOULD run a NSFW image classifier.

When the `per_image_nsfw` feature flag is on (see /api/SPEC.md API-061), the daemon SHOULD instead find the photo-like regions of the screenshot and run the classifier on each region that passes its own skin tone filter, then combine the region scores into one risk. A grayscale region MAY skip the skin tone filter, since the detector can't see skin without color. When no region is found, the whole screenshot SHOULD be scored the same way, as a single region. The skin tone detector used for this SHOULD recognize dark skin tones. Phone screenshots MAY be scored differently from desktop ones, since a desktop can show several windows. When the flag is off, the daemon MUST score screenshots as described above.

Text MUST then be blacked out using an OCR engine. When the text can't be read (no engine, or an engine error), the whole screenshot MUST instead be blurred, relative to its size, so that ordinary on-screen text can't be read but rough shapes and colors remain, and MUST be uploaded as usual. The screenshot is then compressed into small WebP.

The skin tone score MUST be 0 for an image with no skin-toned pixels (e.g. all white or all black) and 1 for an image that is entirely skin-toned. The WebP MUST be scaled down by the same fixed factor on each axis (rounding up, never below one pixel), so that each monitor keeps the same detail however the monitors are laid out.

### CORE-037 Captures after a high rating

A screenshot with a risk of 90% or more, rounded as in CORE-005, MUST make captures more frequent for the next 10 minutes. The daemon MUST at once draw a new time for the next capture, in place of the one already drawn. That capture time and every one drawn during the 10 minutes MUST average 1 minute, and MUST be as random as CORE-003 requires. When the normal average is already 1 minute or less, it MUST be kept. Another such screenshot MUST start the 10 minutes again. Capture times drawn after they end MUST use the normal average.

Only the rating of a screenshot counts, a forced capture (CORE-021) included. Any other event of that risk, such as a `user_stop`, MUST NOT start the 10 minutes. The rules of CORE-003 for skipped captures still apply, so an unchanged screen, which is not rated again, MUST NOT start them again.

A restart or a user stop (CORE-033) MUST NOT end the 10 minutes early, and they MUST keep running down meanwhile. A logout (CORE-009) ends them.

## CORE-005 Uploading

Requests SHOULD be queued to be uploaded in a batch.

See /api/SPEC.md for details on the format.

Batch uploads MUST be stored in the state object and retried with exponentional backoff on each wakeup. A batch that cannot be built MUST back off in the same way rather than be retried immediately. The first wait MUST be 1 second and each further failure MUST double it, up to 20 minutes, with up to 250 milliseconds of jitter added. After a success the next wait MUST start from 1 second again.

The first 3 batches after a login MUST upload without waiting for the batch interval.

While no device credentials are stored, events MUST NOT be queued.

A batch MUST NOT be uploaded while the screen is locked or a screensaver is active, unless an upload was forced by a heartbeat or `flush_batch_now`.

An event with a risk of 90% or more, rounded to a whole percent, MUST force the next batch to upload without waiting for the batch interval. A `heartbeat` MUST do the same and MUST also bypass the screen-locked hold. In the batch's `event_counts` (API-038), an event MUST count as `high` at 70% or more and as `medium` from 40% to below 70%, using the same rounded percentage, so that the counts agree with the labels the web app shows.

A batch MUST hold the waiting events in the order they were queued, and no more than 200 of them (BATCH-002). While 200 or more are waiting, the next batch MUST NOT wait for the batch interval, and the events beyond the 200 MUST go out in the batch after it. An event that cannot be encoded MUST be dropped and logged, rather than hold up the events behind it.

The daemon MUST NOT hash events, MUST NOT send anything to `hash_base_url`, and MUST NOT send `start_seq`, `end_seq` or any other field of the hash chain that versions before 0.1.11 sent (API-038). It MUST ignore `hash_base_url` and `hash_token` in the device settings (API-002) and `batch_already_stored` and `hash_chain_moved` codes, which the API no longer sends. A batch whose response was lost is uploaded again, and the server stores it twice (API-038).

The daemon MUST read a state file written by a version before 0.1.11. Such a file holds events that were hashed and are waiting for a batch, in their encoded form, and events that were not yet hashed. The upgrade step from state version 2 to 3 (CORE-016) MUST put the others after the encoded ones in one queue, so the daemon uploads them in that order, and the daemon MUST ignore the fields of the hash chain (the sequence number, the token and the backoff). It MUST NOT write those fields again.

The daemon MUST log the device out (CORE-009) when a batch upload is answered with HTTP 401 and `code` `invalid_session`, or with HTTP 404 and `code` `device_not_found` (API-003, API-038). It MUST NOT log out on a 401 or 404 with any other code, or with no `code` at all.

> Note: device settings SHOULD be refreshed on process startup and on batch upload and saved to the state object. When a batch cannot be built, for example because no stored recipient key is usable (BATCH-005), the daemon SHOULD also refresh them, since no upload would otherwise bring new ones.

The daemon MUST wrap each batch key as BATCH-005 describes, and MUST keep each wrapping key's `xwing_pub_key` (API-002) wherever it persists recipients.

The daemon MUST save `feature_flags` from the device settings with the rest of the settings, and MUST treat every flag as off until settings have been fetched (see /api/SPEC.md API-061).

The daemon MUST send its version, from `client/version.properties`, in the `X-Virtue-Version` header of every API request, and MUST save `announcement` from the device settings with the rest of the settings (API-068).

## CORE-006 Other events

When the daemon detects that the System Login time changed, it MUST send a "system login at" event (risk 0%).

When the daemon detects thtat hte System Logout time changed, it MUST send a "system logout at" event (risk 0%).

While authenticated, and while monitoring is not stopped (CORE-033), the daemon MUST send a `heartbeat` event (risk 0%) at least once every 24 hours. A stopped device sends nothing, so partners see the days it was stopped as days without logs.

When five screenshot captures fail within 30 minutes, the daemon MUST send a `capture_failed` event (risk 80%, high) and reset the failure count. A failure older than 30 minutes MUST NOT count. From then until a capture next succeeds, `capture_failing` (CORE-010) MUST be true. A capture of an unchanged screen counts as a success, and a skip for a locked screen changes nothing.

The first System Login/Logout time observed (i.e. there is no prior value to compare against) MUST NOT be reported — it only establishes the baseline a later change is measured against. A time that is not more than 1 second later than the last reported one is jitter and MUST NOT be reported.

## CORE-007 Client API

The core MUST expose the following methods to clients. Each blocks until the loop thread has applied and persisted the request, except `status`, which reads the last-committed state directly, and `request_stop`, which is fire-and-forget.

Apps MUST reach every method except `request_stop`, `tick_once` and `queue_note_user_start` through the requests of CORE-030. Those three, and setting the core up, concern the process the core runs in, so each platform calls them natively.

### CORE-030 Requests and replies

The core MUST offer one entry point, `handle(request) -> reply`, encoded as JSON the same way whether it travels over the socket (CORE-025) or through a platform's native function (CLIENT-015):

| Request                                                 | Reply                                      |
| ------------------------------------------------------- | ------------------------------------------ |
| `Login { email, password, device_name?, server? }`      | `LoggedIn { device_id }` (CORE-008)        |
| `Logout`                                                | `Ack` (CORE-009)                           |
| `Status`                                                | `Status { status }` (CORE-010)             |
| `NoteUserStop { source }`                               | `Ack` (CORE-011)                           |
| `NoteUserStart`                                         | `Ack` (CORE-022)                           |
| `QueueUpload { upload }`                                | `Ack` (CORE-012)                           |
| `FlushBatchNow`                                         | `Ack` (CORE-013)                           |
| `ForceCapture`                                          | `Captured { outcome, message }` (CORE-021) |
| `ReportIssue { message, contact_email?, include_logs }` | `Ack` (API-042)                            |

- A request that fails MUST get `Error { code, message, details? }` in its place, carrying the error as CORE-032 describes. A request the core cannot decode, such as one from a newer app, MUST get `unknown_request` rather than no reply.
- The names and fields of the requests the socket carried before this section MUST stay as they were, so an app and a daemon from either side of an upgrade still understand each other's older requests. A field added to a request MUST be optional.
- Logs MUST NOT contain the `Login` password, including when the request cannot be decoded.
- `ForceCapture` MUST reply only once it knows what became of the screenshot, waiting for its batch as CLIENT-008 describes. `outcome` MUST be `uploaded`, `not_captured`, `paused` (CORE-033) or `pending`, and `message` the matching CLIENT-008 wording.
- `ReportIssue` MUST send the report (API-042) to the server of the signed-in device and attributed to it, or anonymously to the default server when signed out. It MUST carry the platform's name and details and, with `include_logs`, its recent logs, redacted and trimmed to the size limit keeping the newest bytes. A blank message MUST fail with `invalid_request` and "Describe the issue before sending the report." before anything is sent.
- When the daemon is not running, the caller MUST answer `Status` and `ReportIssue` itself from the saved state (CORE-010), and MUST fail any other request with `not_running`. Over the socket, any failure to connect MUST count as the daemon not running; only a daemon that accepts the connection and then fails to answer is reported as a failure.
- A platform that drives the daemon with `tick_once` (CORE-015) MUST answer through `handle_once(request) -> reply`, which applies a request the loop would apply with one `tick_once` on the caller's thread, then replies. Its `ForceCapture` reply MUST NOT wait beyond that tick.
- `protocol_version` in the status (CORE-010) MUST go up by one whenever a request or reply is added or changed.

### CORE-031 Request and reply examples

`client/core/vectors/requests.json` MUST hold an example of every CORE-030 request and reply, and of every status field, with an absent optional field left out. The core MUST be tested to decode each example and encode it back to the same JSON. Each app that builds requests or reads replies in its own language MUST be tested against the same examples, so that a field renamed on one side fails CI.

### CORE-008 login

`login(email, password, device_name?, server?, app_transaction_id?) -> device_id`

When `server` is present and not blank, MUST resolve it (CORE-028) before anything else, and MUST use the API it resolves to for the registration and for every later request of the new session. When it is absent or blank, the build's default API URL (CORE-024) MUST be used. MUST register the device with the API before anything else is changed, sending the remembered device id (CORE-035) when there is one for the server being signed in to, so the server can restore that device instead of creating a new one (API-035). A refusal of the registration or its login material MUST fail the login with the server's code and message (API-075, CORE-026). On failure MUST leave the persisted state unchanged, including any existing session, its queued events and screenshot capture. On success, it MUST log out (CORE-009), so that the new session shares no state with the old one except what CORE-039 hands to it. It MUST then store the returned device credentials, settings, and hash token, and MUST enable screenshot capture. The old session's sign-out goes out afterwards (CORE-039), so it can neither delay nor fail the login. It MUST remember the device id it was given (CORE-035). It MUST set the remembered server to `server` as given, without surrounding whitespace, or clear it when `server` is absent or blank. `device_name` is optional; if absent or blank, the platform's configured default name MUST be used. `app_transaction_id` is optional and only an App Store client has one; when present it MUST be sent with the registration (see `api/SPEC.md` API-035).

### CORE-009 logout

`logout()`

MUST keep what CORE-039 needs to send the queued events and the logout to the API, and MUST reset all other persisted state except the remembered server (CORE-008) to its initial value, which clears stored device credentials and queued events, returns the device to the build's default server (CORE-028) and disables screenshot capture. It MUST reply without waiting for the API, whether or not the API can be reached. A logout the daemon performs because the server rejected the device MUST keep `recent_errors` (CORE-018), so that the reason stays visible, and MUST send nothing, since the server has already ended the session. A batch upload that was in flight when the device logged out MUST have its result discarded, so that it cannot restore queued events. The remembered device id (CORE-035) is not part of that state, and logout MUST leave it alone.

### CORE-010 status

```
status() -> {
  is_authenticated, is_running,
  monitoring_stopped, monitoring_stopped_at_ms,
  account_email, device_id, device_name, partner_count,
  pending_batch_count, pending_request_count,
  last_loop_at_ms, last_screenshot_attempt_at_ms, last_screenshot_at_ms,
  last_skip_reason, last_skip_message, capture_failing, last_batch_at_ms,
  headline, recent_errors,
  api_base_url, web_app_url, remembered_server, capture_interval_seconds, batch_window_seconds,
  announcement, protocol_version
}
```

MUST return, without blocking on the loop:

- `is_authenticated` / `is_running` — whether device credentials are stored, and whether the loop is running.
- `monitoring_stopped` / `monitoring_stopped_at_ms` — whether monitoring is stopped (CORE-033), and when the stop began. The time MUST be absent while monitoring is not stopped, and MAY be absent for a stop recorded by a client from before this rule.
- `account_email`, `device_id`, `device_name` — the account and device this install is registered as, where known.
- `partner_count` — the number of partners this device wraps batch keys for: the number of wrapping keys minus the owner's own key. MUST be absent when device settings have never been fetched, which is distinct from a count of zero.
- `pending_batch_count` — the number of events waiting to go out in a batch. `pending_request_count` is retained for clients that read it and MUST equal `pending_batch_count`.
- `last_loop_at_ms` — the timestamp of the last completed tick (if any).
- `last_screenshot_attempt_at_ms`, `last_screenshot_at_ms`, `last_skip_reason`, `last_skip_message` — see CORE-018.
- `capture_failing` — see CORE-006.
- `last_batch_at_ms` — when a batch last uploaded successfully.
- `headline` — the core's part of the CLIENT-006 headline, the first of these that matches: `signed_out` (not authenticated); `paused` (monitoring is stopped, CORE-033); `needs_attention` (`capture_failing`); `active` (a screenshot has been taken); `waiting` otherwise. It MUST NOT depend on `is_running`, so a status computed from the state file gives the same value.
- `recent_errors` — see CORE-018.
- `api_base_url` — the API the current session uses (CORE-028), or the build's default when there is no session or it uses the default.
- `web_app_url` — the web app URL the chosen server reported (CORE-028). MUST be absent when the session uses the build's default server or there is no session.
- `remembered_server` — the server of the last successful login (CORE-008), kept across logout so a sign-in form can offer it again. MUST be absent when that login gave no `server`.
- `capture_interval_seconds`, `batch_window_seconds` — the effective configuration this build is running with, for the diagnostics/advanced section of a client's status page.
- `announcement` — the `DeviceAnnouncement` from the last device settings fetched (API-068), for the client to show (CLIENT-033). MUST be absent when those settings had none or have never been fetched.
- `protocol_version` — the version of the CORE-030 requests and replies this core speaks. A status without it comes from a core older than CORE-030 and MUST be read as version 0.

Every field except `is_running` MUST be derivable from persisted state plus the compile-time configuration, so a client whose daemon process is not running can compute the same status from `state_path` alone and report only `is_running: false`.

### CORE-011 note_user_stop

`note_user_stop(source)`

MUST record that the user explicitly stopped monitoring: it MUST send a `user_stop` event (risk 90%) and stop monitoring (CORE-033), keeping `source` as the stop's source. MUST return an error when the loop did not apply the request or could not persist it (CORE-016), so a platform can refuse to stop monitoring when the stop was not recorded (CLIENT-011). Monitoring MUST then be left as it was: a request the caller gave up waiting for MUST NOT be applied later, and a stop that could not be persisted MUST NOT stay in effect.

### CORE-022 note_user_start

`note_user_start()`

MUST end a stop (CORE-033), so capture and tamper detection (CORE-002) resume, and MUST send a `user_start` event. A no-op, sending nothing, when monitoring is not stopped. MUST return an error, leaving monitoring as it was, in the same cases as `note_user_stop` (CORE-011). The core MUST also offer `queue_note_user_start(only_source)`, a variant that only enqueues this request and returns without waiting for the loop's reply, which the loop applies before anything queued after it, and which ends only a stop recorded with `only_source`, leaving a stop from any other source in place. A caller that is itself about to start the loop (Android's accessibility service restarting it after an `accessibility_off` stop) MUST use that variant: the blocking form waits on a loop that is not yet running and fails with a timeout, and anything the caller queues behind it (such as `login`) waits out the same timeout.

### CORE-012 queue_upload

`queue_upload(upload)`

MUST enqueue the given event directly for batch upload, bypassing the daemon's own capture/lifecycle logic.

### CORE-013 flush_batch_now

`flush_batch_now()`

MUST force the next tick to upload the current batch immediately rather than waiting for the batch interval or a retry backoff.

### CORE-014 request_stop

`request_stop()`

MUST stop the loop after its current tick. The loop MAY be started again afterward. The request stays queued until a loop consumes it, so a caller MUST NOT send it while no loop is running: the next loop to start would stop immediately.

### CORE-015 tick_once

`tick_once()`

MUST apply and persist any currently-queued requests, then MUST run exactly one tick, then MUST return — without waiting for a scheduled wakeup and without looping. For a platform with no way to keep a background thread alive between invocations (iOS's Safari-extension native message handler, which the OS only guarantees runs for the duration of one request/response round trip — see `architecture.md`), this MUST be the method called once per invocation instead of `run_forever`. MUST NOT be called while `run_forever` runs on the same `Daemon`. Two calls on the same `Daemon` MUST take turns rather than fail.

### CORE-021 force_capture_now

`force_capture_now()`

MUST take a screenshot on the next tick even if one is not yet due, still honoring the locked/screensaver gate, and MUST then force the batch holding it to upload as `flush_batch_now` does. While monitoring is stopped (CORE-033) it MUST NOT take one, and MUST still force the upload.

A platform that drives the daemon with `tick_once` has no loop to service this request while the caller waits for it. It MUST instead send the `ForceCapture` request with `handle_once` (CORE-030), whose one tick takes the screenshot and uploads its batch.

## CORE-016 State persistence

State MUST be persisted to a single JSON file (`state_path`) via a tmp-file-plus-rename so a reader never observes a partially-written file. The file MUST record the version of its format. A missing file, or one with no version, is version 0. Every read of the file that a write may follow MUST, before the state is changed, run each upgrade step in order from the file's version up to the current version, and a write MUST record the version those steps reached, so each step runs once. The step from 0 to 1 initializes the state and MUST NOT change its data, because clients before this rule saved version 0 with data already in the version 1 format. A reset of the state, such as a logout, MUST start again from version 0 and run the same steps. A file saved by a newer client MUST keep its version, and the client MUST NOT run any upgrade step on it. Recipients saved without an `xwing_pub_key`, as by clients that predate it, MUST load and are treated as having none.

On platforms where more than one OS process can construct a `Daemon` against the same `state_path` concurrently (iOS: the Safari extension's own daemon and the app's on-demand daemon started to service a blocking client call), each read-modify-write of that state — whether applying a client request or running a tick — MUST be serialized against other processes by holding an OS-level advisory exclusive lock on a sibling lock file (`state_path` with its extension replaced by `.lock`) for the full span from re-reading state through persisting the result. The lock MUST be released between iterations/requests rather than held for a `Daemon`'s whole lifetime, so a process not currently mutating state cannot starve another process's access.

Because a `Daemon`'s working copy is normally cached in memory across iterations to avoid re-reading disk on every tick, a process MUST re-read `state_path` from disk immediately after acquiring the lock and before applying any mutation, rather than trusting its in-memory cache — otherwise its eventual persist would silently discard whatever another process wrote since this process's last read.

This locking MUST NOT be required — though it MAY be applied unconditionally, since it is then always uncontended — on platforms where at most one process ever holds a `Daemon` for a given `state_path` (Linux/Mac/Windows, which route all other processes' access through `ipc.rs`'s socket instead of a second `Daemon`; Android's single-process model).

## CORE-034 State file encryption

The core MUST write every state file it persists through `store_state` (CORE-016) encrypted with AES-256-GCM, never as plain JSON. The file MUST start with a short header (a magic string and a format version byte) followed by a random 12-byte nonce, generated fresh for each write, and then the ciphertext, with the header authenticated. The key is set when the core is built. Distributed builds take it from the build environment (`VIRTUE_STATE_KEY`, 64 hex characters, held as a CI secret and not in the source), and the build MUST fail if the value is set but is not 64 hex characters. A build without it uses a development key from the source, so local and fork builds work. The key MUST NOT appear in the binary as one contiguous 32-byte value, so that `strings` does not show it. This stops casual or quick edits of the file. It does not stop someone who has the key, and is not meant to. A build with one key cannot read a file written with another: that file is unreadable and handled as below, which signs the device out.

A reader MUST still accept a file that is valid plain JSON, as written by clients before this section, so an upgrade signs nobody out. The next write MUST store it encrypted.

A file with the header that fails to decrypt (a changed byte, a truncated file, an unknown format version), or whose decrypted contents cannot be parsed, MUST be handled as an unreadable file (CORE-017): default state, so the user is signed out, with an error logged. It MUST NOT be reported as a tamper event.

## CORE-017 Unreadable state recovery

If `state_path` exists but its contents cannot be parsed into the expected state type (truncated by a crash, corrupted, or written by an incompatible older/newer build), the reader MUST treat this the same as a missing file — falling back to that type's default value — rather than treating it as a fatal error. This MUST be logged (at error level) so the condition is diagnosable, but MUST NOT prevent `Daemon::new` from returning successfully. Losing an unreadable file's contents is an acceptable trade-off against the alternative: a `Daemon` that fails to construct leaves every caller permanently unable to distinguish "not authenticated" from "state unreadable," including on platforms whose UI has no path to report or recover from a `Daemon::new` failure short of clearing the file manually or reinstalling.

Before falling back to the default value, the reader MUST copy the unparseable file's original bytes, unmodified, to a sibling path so they remain available for debugging — otherwise the next persisted write silently overwrites the only evidence of what went wrong. A best-effort failure to write that backup (e.g. a read-only volume) MUST be logged but MUST NOT itself prevent the fallback to the default value. The remembered device id (CORE-035) is not part of that file and MUST survive this recovery. A reader that never writes the file back, such as a status read while the daemon is down (CORE-030), MUST NOT write the backup, since it may run every few seconds; it SHOULD NOT build anything a status does not need, such as an API client.

## CORE-018 Retained status data

For a client's status page to be useful, the daemon MUST retain the following in persisted state rather than only emitting it as an upload event or a log line:

- `last_screenshot_attempt_at_ms` — the time of the most recent tick at which a screenshot was due and acted on, whether it resulted in an upload, a skip, or a failure.
- `last_screenshot_at_ms` — the time of the most recent screenshot that was actually captured and enqueued for upload.
- `last_skip_reason` — why the most recent attempt did not produce a screenshot (see CORE-003's gates, plus capture failure and a protected screen). It MUST be cleared as soon as an attempt succeeds, so a stale reason cannot outlive the condition that caused it.
- `last_skip_message` — `last_skip_reason` in the words CLIENT-007 gives, for a client to show as it is. It MUST be absent when there is no reason. It is derived from the reason and is not persisted.
- `recent_errors` — a bounded, newest-first ring of the most recent errors the daemon hit (capture, batch upload, settings refresh, state persistence), each with the time it occurred, a short stable context identifier, and the error's message. The ring MUST be capped (20 entries) so state cannot grow without bound, and MUST survive a restart, since a client whose daemon has just crashed and restarted is exactly when this is worth reading.

## CORE-019 Repeated restart detection

The daemon SHOULD track the timestamps of its own restarts, pruned to a
rolling 10-minute window, and SHOULD alert once 20 restarts fall within that
window. A restart while monitoring is stopped (CORE-033) MUST NOT be recorded
or alerted on, since partners already know monitoring is off. A restart exactly 10 minutes old is
still within it. Alerts MUST be rate-limited to at most one per 30 minutes,
and one is allowed again exactly 30 minutes after the last. The restart-timestamps array MUST be cleared once
the threshold is reached, alert sent or not. The event SHOULD be called
"repeated_restarts". This check MUST be skipped where `lifecycle_enabled` is
false (see CORE-002).

## CORE-029 DNS filter check

The device settings MAY name a check domain (`dns_filter_domain`) that the owner blocks in their DNS filter. A domain that is empty after trimming whitespace MUST be treated as absent. The daemon MUST only report on the filter and MUST NOT block or change any DNS traffic.

While authenticated and while the settings name a check domain, the daemon MUST check it as soon as it first appears or changes, then again after a delay drawn anew at random for each check. The delay MUST follow an exponential distribution with a mean of 20 minutes, clamped to between 1 and 60 minutes, so that the time since the last check does not tell when the next one comes. The random source MUST NOT be predictable from earlier delays. The daemon MUST NOT start a check while it stops (CORE-014), so the network cannot hold up a stop; a check that is due then runs after the next start. A check MUST run off the daemon loop, so its network work never delays a tick or an answer to an app; the loop records its outcome once it arrives. Only one check MAY run at a time. A check that has not finished 2 minutes after it started MUST be given up: the daemon MAY then start the next one and MUST ignore the given-up check's outcome. A check MUST look domains up through the operating system's resolver. An answer counts as blocked when the lookup fails or returns only unspecified (`0.0.0.0`, `::`) or loopback addresses. A domain is reachable when its answer is not blocked and one of its other addresses completes a TLS handshake on port 443 with a certificate valid for that domain, as the device's trust store judges it. A blocked answer MUST NOT be connected to. Each connection MUST give up after 5 seconds, and the daemon MAY try only the first few addresses of an answer.

A check MUST first try the control domains `virtueinitiative.org`, `apple.com`, `microsoft.com`, `google.com` and `one.one.one.one`, in that order, stopping at the first reachable one, and then the check domain.

- If no control domain is reachable, the network is down or behind a captive portal, and the result is unknown: the daemon MUST NOT send an event, MUST keep the last result, and MUST check again after 10 minutes.
- Otherwise the result is unfiltered when the check domain is reachable, and filtered when its answer is blocked or an address tried answers the TLS handshake without a valid certificate for it. A filter that answers with the address of a block page is filtered this way, since the block page cannot show a valid certificate for the check domain.
- When no address tried answers at all (the connection is refused, reset, closed or times out), the check domain is unreachable, which a flaky network causes as well as a filter. The result is then unknown as above, except that the third unreachable check in a row for the same domain is filtered, since some filters answer with an address that refuses connections. The daemon MUST persist this count with the last result, and any other result for the domain MUST reset it.

The daemon MUST persist the last result and MUST send an event only when it changes:

- `dns_filter_inactive` (risk 80%) when the first result for a domain is unfiltered, or when it changes from filtered to unfiltered. A first result of filtered MUST NOT send an event.
- `dns_filter_active` (risk 0%) when it changes from unfiltered to filtered.
- `dns_filter_check_removed` (risk 80%) when fetched settings stop naming a domain. The daemon MUST then forget the last result. The server already emails partners when the check is turned off (API-020, API-030), so this event MUST NOT be extra-high-risk, which would email them again from every device.

When the domain changes to another domain, the daemon MUST forget the last result without sending an event. Each event carries the domain it is about (BATCH-003).

## CORE-023 Logging

The core MUST NOT install a logging subscriber itself; each platform does. The default log filter MUST be `info`, with `virtue_core` at `debug`, in release builds as well as debug builds.

A platform with a rolling file log MUST keep only the 14 most recently modified files whose names start with the log prefix, and MUST NOT delete other files in the directory.

The log excerpt attached to a bug report (API-042) MUST be built from file modified times, not file names. It MUST contain every log file modified in the last 24 hours, oldest first, or the newest file alone when none is that recent. Opaque session tokens and JWT-shaped strings in it MUST be replaced with `[redacted]`, and other text MUST be left unchanged. It MUST be absent when there are no log files or they are all empty.

## CORE-024 Configuration

The default API base URL is fixed at build time. It and any server chosen at login (CORE-028) MUST be stored with surrounding whitespace and any trailing slashes removed.

## CORE-025 Cross-process IPC

On Linux and macOS, the CLI and tray run as a separate process from the daemon. The daemon MUST serve the CORE-030 requests to them over a Unix socket, one JSON message per line, answering each with one reply line. It MUST serve each connection independently, so that one client's slow request, such as a sign-in, MUST NOT hold up another client's `Status`. Requests on one connection are answered in order. A caller MUST stop waiting for a reply after 2 minutes, so a daemon that never answers cannot leave it waiting forever. A caller that gives up this way MUST fail with `timed_out`. A reply the caller cannot decode, as from a daemon of another version still running after an upgrade, MUST fail with `unknown_reply`, whose message says to restart Virtue. A failure reply with an empty message, which no daemon is meant to send, MUST reach the caller with the generic message for its code (CORE-032).

## CORE-032 Errors

Every error the core reports to an app MUST carry:

- `code`: a stable `snake_case` string for programs to branch on. A released code MUST keep its name and meaning. An app MUST NOT branch on the message.
- `message`: a full sentence for a person, saying what happened and what to do. It MUST always be present and MUST be safe to show as is, so it MUST NOT be developer text such as an HTTP status line, a file path or a library's error.
- `details`: optional, for developers. An app MUST NOT show it as the message, and SHOULD log it.

An error from the server MUST keep the server's code and message (CORE-026). A failure the core detects itself MUST use one of these codes, with the message given here unless a section names a more specific one:

| Code                     | When                                                                                              | Message                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `cannot_reach_server`    | A request never got a reply: no network, unknown host, refused or timed out connection, TLS error | Can't reach Virtue. Check your internet connection and try again.                      |
| `bad_server_reply`       | A successful reply the core cannot read                                                           | The server sent a reply Virtue could not read. Try again later.                        |
| `server_error`           | A failure reply without a code (CORE-026)                                                         | As CORE-026 says.                                                                      |
| `not_signed_in`          | The request needs a session and there is none                                                     | This device is not signed in. Sign in and try again.                                   |
| `not_running`            | No daemon or loop is running to answer (CORE-030)                                                 | Virtue's background service isn't running. Restart Virtue and try again.               |
| `timed_out`              | The daemon did not answer in time (CORE-025)                                                      | Virtue's background service didn't answer. Restart Virtue and try again.               |
| `unknown_request`        | The core cannot decode a request (CORE-030)                                                       | Virtue could not understand this request. Restart Virtue to finish updating.           |
| `unknown_reply`          | A caller cannot decode the daemon's reply (CORE-025)                                              | Virtue's background service is a different version. Restart Virtue to finish updating. |
| `invalid_request`        | A request asks for something invalid                                                              | That request isn't valid. Check what you entered and try again.                        |
| `invalid_server_address` | A server address the core cannot use (CORE-028)                                                   | As CORE-028 says.                                                                      |
| `server_not_found`       | No Virtue server at the address (CORE-028)                                                        | As CORE-028 says.                                                                      |
| `failed`                 | Anything else                                                                                     | Something went wrong in Virtue. Try again, and report an issue if it keeps happening.  |

A local failure's details SHOULD hold the underlying error.

## CORE-026 API error messages

When the API replies with a non-2xx status, the error reported to the caller (CORE-032) MUST be read from the body:

- When the body is a JSON object with a non-empty string `code` and a non-empty string `message` or `error` (`message` first, then `error`, which is what the API sends (API-075)), the error MUST carry that `code`, that text as its message, and the body's `details`, if any, as its details. The texts `Bad Request`, `Unauthorized` and `Not found`, which the API keeps only for released clients (API-075), MUST be replaced by the generic sentence below.
- Otherwise, as with a proxy's error page, the error MUST have the code `server_error` and a generic sentence for the status as its message: "The server had a problem. Try again later." for a 5xx status, and "The server could not complete this request. Try again later." for any other. Its details MUST be the body text, or the status code and its reason phrase (e.g. `HTTP 502 Bad Gateway`) when the body is missing or empty.

Validation `details` MUST NOT be used as the message.

## CORE-028 Choosing a server

A user MAY sign in to a server other than the build's default (CLIENT-034). Before a login uses the URL the user gave, the core MUST resolve it:

- Surrounding whitespace and trailing slashes MUST be removed, and a URL with no scheme MUST be read as `https://`.
- The URL MUST use `https`, except that `http` MAY be used with a loopback host (`localhost`, `127.0.0.1` or `[::1]`). Any other URL MUST fail with `invalid_server_address` and "The server address must start with https://."
- The core MUST ask for the health payload (API-007) at the URL and, if that does not reply with the name `Virtue Initiative API`, at the URL with `/api` added. It MUST accept the first that does. If neither does, it MUST fail with `server_not_found` and "No Virtue server found at <url>." naming the URL as resolved so far, except that when neither request got any HTTP reply, as with no network or an unknown host, it MUST fail with `cannot_reach_server`.
- The accepted API URL, and the `app_url` from its health payload when present and an `http` or `https` URL, MUST be stored with the device credentials, so they last as long as the session and logout clears them (CORE-009).
- A session with no stored server, including one from a build before this rule, MUST use the build's default API URL.

## CORE-035 Remembered device id

On every successful login (CORE-008) the core MUST write the device id the server returned, and the API base URL the session uses (CORE-028, normalized as CORE-024 says, or none for the build's default server), to a small separate file beside the state file. It is not encrypted and holds nothing secret: the server only honors the id for an account whose password is given with it (API-035). Logout (CORE-009) and recovery from an unreadable state file (CORE-017) MUST NOT remove or change it, so the same device can sign back in after either. A missing or unparseable file MUST read as nothing remembered, and a failure to write it MUST NOT fail the login.

A login MUST send the remembered id as `device_id` only when the server it signs in to is the one the id was remembered for, compared by API base URL. Otherwise it MUST send none, so one server's device is never named to another.

## CORE-039 Unsent sign-outs

A logout (CORE-009) MUST move the session it ends into a list of unsent sign-outs in the persisted state (CORE-016). Each MUST hold only the session's device credentials, its queued events and its retry counts. The list MUST survive a restart and later logins and logouts, and a state file without one MUST read as having none. No part of it MAY show in `status` (CORE-010), and nothing MAY be added to an entry's events after the logout.

The daemon MUST try to send each unsent sign-out on every tick on which its retry is due, whether or not a device is signed in, monitoring is stopped (CORE-033) or the screen is locked. It MUST also try once when it is constructed, if a retry is due, for a platform that keeps no loop running. A try MUST send, with that session's token and to its server:

1. If events are queued, a settings request (API-036), to encrypt for the current recipients, and then the events in batches as CORE-005 describes. A try MUST upload at most 3 batches, and the next tick MUST continue at once with the rest.
2. Once no events are left, the logout (API-037).

An event MUST be removed as soon as its batch is accepted, and the entry as soon as the logout is, so that neither is sent again. A failed try MUST back off as a batch upload does (CORE-005), and the retry time counts towards the wakeup time (CORE-020). The daemon MUST remove an entry without sending more when:

- the server answers that its session has ended (CORE-005), because the token can never work again; or
- 2000 tries in a row have failed, about four weeks of running at the longest backoff, because the server is taken to be gone.

If the events have failed 20 tries in a row for a reason other than the server being out of reach, the next logout MUST be sent without them, so that a batch the server keeps refusing cannot hide the sign-out.

A login MUST NOT send an earlier sign-out before it registers. When the login gets the same device from the same server as an unsent sign-out, the server has already ended the old session and told partners when the device last reported (API-035). The daemon MUST then remove the entry, put its events at the front of the new session's queue, and send no logout for it. An entry for any other device or server MUST stay in the list and use only its own token, so it cannot end the new session.
