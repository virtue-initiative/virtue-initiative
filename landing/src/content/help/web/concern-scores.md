---
title: 'Concern scores'
description: 'How screenshots are scored for concern, and what each level means.'
topic: activity
order: 2
---

Every screenshot in your activity feed is automatically scored for concern by an
on-device classifier. This is not a person's judgment. It is an automated
estimate meant to help you find the entries most worth a closer look. A high
risk alert does not prove guilt. Remember, the goal of the app is not to bring
shame, but to be an encouragement to live with integrity.

## Levels

Each score is shown as a percentage alongside one of four levels:

- **Low**: 1% to 39%
- **Medium**: 40% to 69%
- **High**: 70% to 89%
- **Alert**: 90% and above

## Alert-level emails

When a screenshot scores in the Alert range, an email notifying accountability
partners is sent immediately, rather than waiting for the next regular
summary. This is meant to surface the small number of events that are most
likely to need prompt attention.

:::release{version="0.1.11"}
Some entries that are not screenshots are also in the Alert range, such as
[Monitoring Stopped by User](/help/web/log-types#monitoring-stopped-by-user) and
[Protected Screen](/help/web/log-types#protected-screen). Those scores are fixed.
They say that monitoring was interrupted, not that anything explicit was on the
screen.
:::

:::release{version="0.1.11"}
Each partner gets at most one email about a screenshot in the Alert range per
device every 10 minutes. The activity page still shows every screenshot. Emails about
anything else, such as stopping the app, are not limited.

After a screenshot in the Alert range, the app takes screenshots about once a minute
for the next 10 minutes. Another one starts the 10 minutes again.
:::
