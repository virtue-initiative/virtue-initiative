---
title: 'What Virtue monitors on Linux'
description: 'Everything the Virtue app on Linux captures and sends.'
navTitle: 'Linux'
topic: monitoring
order: 4
---

This page lists everything the Virtue app on Linux captures and sends.

## Screenshots

- Virtue takes a screenshot of all your screens at random times, about every 5 minutes on average.
- No screenshot is taken while the screen is locked or the screensaver is on.
- If the screen has not changed since the last screenshot, Virtue sends a note saying so instead of a new screenshot.

:::release{version="0.1.11"}

- After a screenshot scores in the [Alert range](/help/web/concern-scores), Virtue takes screenshots about once a minute for 10 minutes. Another one in that range starts the 10 minutes again.

:::

## Privacy

- Before a screenshot leaves this computer, Virtue blacks out any text it finds, then shrinks and blurs the image.
- Virtue rates each screenshot for explicit content on this computer. See [concern scores](/help/web/concern-scores).
- Screenshots are encrypted so only you and your partners can see them. See [security and encryption](/help/security).

## Other reports

- Virtue reports when monitoring is paused or stopped, and when a screenshot is missed or fails.
- Virtue reports when you log in to or out of this computer.
- Virtue sends a daily check-in to show it is running.

## What Virtue does not record

Other than screenshots, Virtue does not record keystrokes, website addresses, app names, window titles, audio, or location.
