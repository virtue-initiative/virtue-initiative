---
title: 'Decryption errors'
description: 'Why a batch of screenshots sometimes fails to decrypt, and what to do about it.'
topic: activity
order: 4
---

Every screenshot batch a device uploads is encrypted before it leaves the
device, and only decrypted in your browser when you view your logs (see
[Security and encryption](/help/security)). Occasionally a batch
permanently fails to decrypt. This page explains why, and what you need to
do about it, if anything.

:::release{version="0.1.11"}
Batch decryption failures are visible in the **Decryption stats** dialog on
the Activity page (the info icon next to the sync status line), grouped by the
underlying error message.
:::

:::until{version="0.1.11"}
Batch decryption failures are visible in the **Decryption stats** dialog on
the Logs page (the info icon next to the sync status line), grouped by the
underlying error message.
:::

## Common causes

There are two known causes of a permanent decryption failure:

### Password reset

Resetting your password always generates a new private key. There is no way
to recover the old one. Any batch encrypted before the reset can no longer
be opened afterward. This is expected and not a sign of data loss; it is a
side effect of how the reset flow re-establishes your key from scratch.

Changing your password in **Settings** keeps your private key, so it does not
cause these failures. If you still know your password, change it there
instead of resetting it.

### Client/server version mismatch

A client running a very old or very new version may produce a batch format
the web app does not understand (or vice versa). Update your on-device app to the
latest version to prevent this for future batches; already-uploaded batches in
the old format may still fail.

## What to do

A handful of permanently failed batches is normal after a password reset and
not a cause for concern. If failures are not explained by a recent password
reset or a known version mismatch, [report a
problem](/help/reporting-an-issue) from the app or website and include the
error message shown in the dialog, so we can investigate.
