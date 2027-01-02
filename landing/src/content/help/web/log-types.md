---
title: 'Activity types'
description: 'What each entry in your activity feed means, and which ones are alerts.'
topic: activity
order: 1
---

Every entry in your activity feed has a **type** and a matching icon. Most entries are
routine activity (screenshots, sign-ins). A few are **alerts** that flag an
interruption in monitoring. Some of these may call for a follow-up conversation with your partner.

Open any entry to see its details, the device it came from, and a link back to
this page.

## Screenshot

A screenshot was captured on the device. This is the most common entry. The
monitoring app captures the screen at random moments, about every five
minutes on average, while it is running.

:::release{version="0.1.11"}
After a screenshot scores in the [Alert range](/help/web/concern-scores), the app
captures the screen about once a minute for 10 minutes.
:::

## Screenshot Skipped

Monitoring was active but no screenshot was uploaded. Either the screen had
not changed since the last capture, or the screen was locked, showing the
screensaver, or turned off. This keeps the timeline continuous without storing
redundant images.

## System Login

The user logged in to this computer, or the computer started up (on systems
without a separate login step).

## System Logout

The user logged out of this computer, or the computer was shut down.

## Screenshot Missed

A scheduled screenshot was noticeably late, or several recent ones added up to
a longer-than-expected delay, and it was not explained by a nearby sign-in,
sign-out, or the device being asleep. Time spent asleep does not create this
event. It usually means the monitoring app was not running for a while, for
example because it was killed or frozen, or the device was too busy to run it
on time. Being offline does not cause it. An occasional one is normal; frequent ones are
worth investigating.

## Monitoring Stopped by User

A user stopped the monitoring process intentionally, generally by choosing to
stop monitoring in the app.

## Monitoring Resumed by User

A user resumed monitoring after previously stopping it.

## Repeated Restarts

The monitoring process started many times in a short span (20 or more times
within 10 minutes). This can indicate someone is repeatedly trying to disable
monitoring by killing the process, or a genuine crash loop. Updates can also
cause a few restarts, but not this many. Investigate if you see this.

## Alert

A general alert was raised. Open the entry to read the alert message.

## Capture Failed

Screenshot capture failed several times in a row on the device (5 failures
within 30 minutes). This usually points to a configuration or permissions
problem with screen capture. See the [installation guide](/download) for your
platform.

:::release{version="0.1.11"}

## Protected Screen

An app blocked screenshots, so Virtue could not capture the screen. No picture is sent, and the
entry does not name the app.

An alert means that the app was a web browser. Private browsing causes this, such as Chrome's
Incognito tabs. A browser can also block screenshots of a password or payment screen, and Virtue
cannot tell the two apart, so an alert does not mean that anyone did something wrong.

The first entry from a web browser is an alert, and partners are emailed right away. While the
browser keeps blocking screenshots, each later entry shows 0% and no email is sent. Once
Virtue has taken a normal screenshot 10 minutes or more after the last one a browser blocked, the
next one it blocks is a new alert.

Any other app, such as a banking app or a password manager, shows 0% and sends no email. It is
recorded only when it fills most of the screen.

Only Android 14 and later sends this entry. Older versions of Android send a
black picture instead.
:::

## DNS Filter Off

The device looked up its DNS check domain and got a normal answer, so the DNS
filter is not blocking it. The filter may be turned off or bypassed, or the
domain may have been removed from its block list.

See [DNS filter check](/help/web/dns-filter-check) for how the check works.

## DNS Filter On

The device's DNS filter blocks the DNS check domain again after an earlier
DNS Filter Off entry.

## DNS Check Removed

The device owner cleared their DNS check domain or turned the check off for this
device, so the device no longer checks its DNS filter.

## Developer

A developer or diagnostic log entry. These are produced by developer tooling and
are not part of normal monitoring.

## Daily Check-in

Once a day, your device sends a small update to confirm that monitoring is
still active, even when there is nothing else to report.
