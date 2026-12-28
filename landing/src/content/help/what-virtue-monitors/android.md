---
title: 'What Virtue monitors on Android'
description: 'Everything the Virtue app on Android captures and sends.'
navTitle: 'Android'
topic: monitoring
order: 5
---

This page lists everything the Virtue app on Android captures and sends.

:::release{version="0.1.12"}
Virtue uses the Accessibility permission to take screenshots. On Android 14 and later, it also uses it to check whether an app on your screen blocks screenshots. The permission lets an app read what is on your screen, but Virtue looks only at which apps are on your screen, whether each one is a web browser and whether it blocks screenshots. Virtue does not read the text on your screen or what you type or tap, and it never sends or saves the name of an app.
:::

:::until{version="0.1.12"}
Virtue uses the Accessibility permission only to take screenshots. It does not read what you type or tap.
:::

## Screenshots

- Virtue takes a screenshot of your whole screen at random times, about every 5 minutes on average.
- No screenshot is taken while the screen is off.
- If the screen has not changed since the last screenshot, Virtue sends a note saying so instead of a new screenshot.

:::release{version="0.1.11"}

- After a screenshot scores in the [Alert range](/help/web/concern-scores), Virtue takes screenshots about once a minute for 10 minutes. Another one in that range starts the 10 minutes again.

:::

:::release{version="0.1.12"}

- Some apps block screenshots, including Chrome's Incognito tabs and some banking apps. Virtue cannot see those screens.
- On Android 14 and later, your partners get an alert when a web browser blocks screenshots. They get one alert, then an entry with no alert for each blocked screenshot after it. The next blocked screenshot is a new alert only if Virtue took a normal screenshot 10 minutes or more after the last blocked one. A browser can also block screenshots of a password or payment screen, and Virtue cannot tell that apart from private browsing.
- When another app that fills most of the screen blocks screenshots, your partners see an entry with no alert. If the app fills less of the screen, Virtue sends a picture with a black area.
- The entry never names the app. See [Protected Screen](/help/web/log-types#protected-screen).
- On Android 11 to 13, Virtue sends a black picture instead, with no alert.

:::

## Privacy

- Before a screenshot leaves this device, Virtue blacks out any text it finds, then shrinks and blurs the image.
- Virtue rates each screenshot for explicit content on this device. See [concern scores](/help/web/concern-scores).
- Screenshots are encrypted so only you and your partners can see them. See [security and encryption](/help/security).

## Other reports

- Virtue reports when monitoring is paused or stopped, and when a screenshot is missed or fails.
- Virtue reports when this device restarts.
- Virtue sends a daily check-in to show it is running.

## What Virtue does not record

Other than screenshots, Virtue does not record keystrokes, website addresses, app names, window titles, audio, or location.
