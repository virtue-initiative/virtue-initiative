# Virtue Initiative API Server

## API-001 Overview

This spec defines the main API server for Virtue Initiative. It handles users, devices and batches.

### API-002 Types

**Basic Types**

- `UUID`: UUIDv4 string
- `DateTime`: millisecond Unix timestamp
- `Base64`: base64-encoded binary
- `Base64URL`: URL-safe base64 without padding, as WebAuthn uses
- `RegistrationResponseJSON`, `AuthenticationResponseJSON`, `PublicKeyCredentialCreationOptionsJSON`, `PublicKeyCredentialRequestOptionsJSON`: the JSON forms of WebAuthn credentials and options defined by the W3C WebAuthn Level 3 specification
- `RefreshToken`: opaque web-session string, prefixed by purpose (e.g. `wst_...`). Set as the HTTPOnly `refresh_token` cookie by `POST /login`, `POST /signup`, and `POST /email-verification/validate` for an email change.
- `HashServerToken`: an opaque placeholder string that carries no authority. The hash server is gone (API-076), so the server MUST return the fixed string `unused` wherever a `HashServerToken` appears. Clients before version 0.1.11 require the field to be a non-empty string and send it back to `POST /hash` (API-076), which ignores it.
- `DeviceRefreshToken`: opaque string returned by `POST /d/device`

**HashParams**

```json
{
  "version": "argon2id-v1",
  "algorithm": "argon2id",
  "memory_cost_kib": 131072,
  "time_cost": 5,
  "parallelism": 1,
  "salt_length": 16,
  "hkdf_hash": "sha256"
}
```

**User**

```js
{
  "id": UUID,
  "email": "user@example.com",
  "email_verified": true,
  "email_bounced_at": DateTime | null,
  "created_at": DateTime,
  "settings": {
    "email_frequency": "none" | "alerts-only" | "daily" | "weekly",
    "timezone": "America/New_York"
  },
  "name": "Name" | undefined,
  "pub_key": Base64 | undefined,
  "encrypted_priv_key": Base64 | undefined,
  "xwing_pub_key": Base64 | undefined,
  "encrypted_xwing_priv_key": Base64 | undefined,
  "dns_filter_domain": "example.net" | null,
  "feature_flags": ["flag_key", ...],
  "has_password": true | false,
  "passkeys": [Passkey, ...]
}
```

`email_verified` says whether the user has confirmed their email (see API-077). `created_at` is when the account was created.

`feature_flags` lists the keys of the flags enabled for this user (see API-061).

`pub_key` and `encrypted_priv_key` are the user's X25519 key pair, and `xwing_pub_key` and `encrypted_xwing_priv_key` are the X-Wing key pair (BATCH-005). Each private key is encrypted with the password wrapping key. The X-Wing fields are absent for an account with no X-Wing key. `pub_key` MUST stay the X25519 key.

`dns_filter_domain` is the domain the user blocks in their DNS filter, or `null` until they set one (API-020). It applies to all the user's devices (see DeviceSettings).

`has_password` is `false` for an account made with a passkey that has not added a password since (API-083). Such an account has no `encrypted_priv_key` or `encrypted_xwing_priv_key`. `passkeys` lists the account's passkeys, oldest first, and is empty for an account with none.

**Passkey**

```js
{
  "id": UUID,
  "credential_id": Base64URL,
  "name": "iCloud Keychain",
  "created_at": DateTime,
  "last_used_at": DateTime | null,
  "backed_up": true | false,
  "encrypted_priv_key": Base64,
  "encrypted_xwing_priv_key": Base64 | undefined
}
```

`credential_id` is the WebAuthn credential ID, as the browser reports it. `backed_up` says whether the authenticator reported the passkey as synced to other devices. `encrypted_priv_key` and `encrypted_xwing_priv_key` are the account's private keys, encrypted with this passkey's wrapping key (API-083); `encrypted_xwing_priv_key` is absent for an account with no X-Wing key.

**Device**

```js
{
  "id": UUID,
  "owner": UUID,
  "name": "My Laptop",
  "platform": "linux",
  "dns_filter_disabled": false,
  "last_batch_at": DateTime | null,
  "status": "online" | "offline" | "logged_out"
}
```

**BatchData**

```js
{
  "id": UUID,
  "user_id": UUID, // the owner of the device
  "device_id": UUID,
  "start_time": DateTime,
  "end_time": DateTime,
  "version": "v0.1" | "v1" | "...",
  "url": "https://.../user/.../batches/...enc",
  "encrypted_key": Base64,
  "created_at": DateTime
}
```

**PartnerInfo**

```js
{
  "id": UUID,
  "user": {
    "id": UUID | undefined,
    "email": "partner@example.com",
    "name": "Partner Name" | undefined
  },
  "status": "pending" | "accepted" | "invite_failed",
  "created_at": DateTime,
  "accepted_at": DateTime | undefined
}
```

`created_at` is when the invite was sent. `accepted_at` MUST be set when the invite is accepted (API-025) and MUST be omitted for a partnership that has not been accepted.

`invite_failed` MUST only be reported in `watchers`, for a pending partnership whose invite token has a bounce (see API-056).

**DeviceSettings**

```js
{
  "id": UUID,
  "name": "My Laptop",
  "platform": "linux",
  "dns_filter_domain": "example.net" | null,
  "wrapping_keys": [
    {
      "user_id": UUID,
      "pub_key": Base64,
      "xwing_pub_key": Base64 | undefined
    }
  ],
  "hash_base_url": "https://...",
  "hash_token": HashServerToken, // always "unused" (API-076)
  "owner_email_verified": true | false,
  "feature_flags": ["flag_key", ...],
  "announcement": DeviceAnnouncement | null
}
```

`owner_email_verified` says whether the device's owner has confirmed their email (see API-077), so the device can remind them.

`xwing_pub_key` is present when that user has an X-Wing key (BATCH-005). `pub_key` MUST be the X25519 key either way.

`feature_flags` lists the keys of the flags enabled for the device's owner (see API-061). `announcement` is the announcement chosen for this device (see API-068).

**DeviceAnnouncement**

```js
{
  "message": "Version 0.2.0 is out. Update by hand to keep monitoring.",
  "url": "https://..." | null,
  "level": "info" | "warning" | "urgent"
}
```

**Announcement**

```js
{
  "id": UUID,
  "message": "...",
  "url": "https://..." | null,
  "level": "info" | "warning" | "urgent",
  "platforms": ["windows", "macos", ...] | null, // null means every platform
  "below_version": "0.2.0" | null,                // null means every version
  "created_at": DateTime
}
```

`dns_filter_domain` is the owner's `dns_filter_domain` (see User), which the device uses for the check in CORE-029. It MUST be `null` when the owner has none or the device has `dns_filter_disabled` set (API-030), and MUST reflect the current values of both each time settings are returned.

**FeatureFlag**

```js
{
  "key": "new_report_tab",
  "rollout_percent": 25,         // integer, 0 to 100
  "description": "..." | null,
  "overrides": [
    { "user_id": UUID, "email": "user@example.com", "enabled": true | false }
  ],
  "created_at": DateTime,
  "updated_at": DateTime
}
```

**AnalyticsMetrics**

Headline numbers computed over the whole database (see API-051). Every field is a raw count; ratios such as devices per person are derived by the client and MUST NOT be stored. Snapshots stored before a field was added MAY omit it.

```js
{
  "users": { "total": Number, "verified": Number, "new_1d": Number, "new_7d": Number, "new_30d": Number },
  "active_users": { "d1": Number, "d7": Number, "d30": Number },
  "uploading_users": { "d1": Number, "d7": Number, "d30": Number },
  "active_devices": { "d1": Number, "d7": Number, "d30": Number },
  "devices": {
    "total": Number,
    "owners": Number,
    "by_platform": { "linux": Number, ... },
    "by_version": { "linux": { "0.1.10": Number, "unknown": Number, ... }, ... }
  },
  "batches": { "total": Number, "d1": Number, "d7": Number },
  "partners": { "total": Number, "accepted": Number, "pending": Number, "watched_users": Number },
  "locked_passwords": { "total": Number },
  "newsletter": { "subscribers": Number }
}
```

**AnalyticsSnapshot**

```js
{
  "day": "2026-09-18",          // UTC calendar day the snapshot belongs to
  "metrics": AnalyticsMetrics,
  "created_at": DateTime        // when the metrics were computed
}
```

**AdminQueryPreset**

```js
{
  "name": "signups_by_day",
  "label": "Signups by day",
  "description": "New accounts per UTC day over the last 30 days."
}
```

**AdminQueryResult**

```js
{
  "columns": ["email", "created_at"],
  "rows": [["a@example.com", 1700000000000], ...],
  "truncated": false,          // true when more than `limit` rows matched
  "rows_read": 1234            // rows the database scanned to answer (what D1 bills)
}
```

### API-003 Authentication

The client MUST provide a refresh token in the Authorization header or a `refresh_token` cookie to access authenticated routes.

Additionally, the client SHOULD use a cookie store to store any short lived JWT access token the server MAY provide.

The server MUST reject any request that is missing a refresh token or a JWT cookie with **HTTP 401**. The server MAY reject any request with an invalid session token (even if it contains a valid cookie). A missing, invalid, expired or wrong-type session token MUST be answered with **HTTP 401** and `code` `invalid_session` (API-075). Clients end a session on this code, so the server MUST NOT use it for any other failure.

There are **TWO** types of tokens:

1. **Web Tokens**, these are the normal tokens, granted on `POST /login` and `POST /signup`
2. **Device Tokens**, these are device tokens, granted on `POST /d/device` and have a limited scope.

### API-004 Validation

The server SHOULD validate every request shape against a schema and return **HTTP 400** on failure. A body that is not valid JSON, on a route that takes JSON, MUST get **HTTP 400** with an `error` message.

A path ID that is not a UUID names nothing, so the server MUST answer it as it answers an unknown ID, and MUST NOT answer **HTTP 500**. Authentication still comes first.

### API-005 Backwards compat

The client MUST accept extra fields in the response body.

The client MUST prefixed the API with the current major version. For versions before `v1`, use `v0.x`. The server SHOULD return **HTTP 410 Gone** if it no longer supports a version.

```
  /api/v0.1/...
  /api/v0.2/...
  /api/v1/...
  /api/v2/...
```

The API version SHOULD match the major version of the codebase (see client/version.properties).

### API-006 Status codes

The server SHOULD return **HTTP 204** for responses with no body, and **HTTP 200** otherwise —
including for endpoints that create a resource.

### API-007 `GET /` - Health

MUST NOT require authentication. MUST return this shape:

```json
{
  "name": "Virtue Initiative API",
  "version": "1.0.0",
  "commit": "51e8a2690a19adcfdbd62494cc8b2b83f24c560b",
  "status": "ok",
  "app_url": "https://app.virtueinitiative.org"
}
```

The version SHOULD match the version of the codebase. `app_url` MUST be the web app URL this server's emails link to, so a client signed in to a self-hosted server can link to the right website (CORE-028).

The same payload MUST also be served at `/api`.

## API-008 Users and authentication

### API-077 Confirming an email

An account is created before its email is confirmed, and confirming MUST NOT be required for anything: an unconfirmed account can sign in, add devices, invite partners and read logs. The server MUST mark an account's email as confirmed (`email_verified`) when:

- its owner follows the link in a confirmation email while signed in to that account (API-017);
- it signs up with, or accepts, a partner invite that was emailed to the same address (API-010, API-025);
- it follows the link in an email change (API-017) or a password reset (API-014).

Until then, nobody has shown that the account's owner reads mail at that address, so it may be a typo or someone else's address. The server therefore:

- MUST NOT send the account any email except a confirmation email and a password reset. Mail that does not come from the account, namely a partner invite, a newsletter confirmation (API-058) and the reply to a bug report (API-042), is not affected;
- MUST say in a partner invite (API-023) from an unconfirmed account that its email has not been confirmed;
- MUST NOT let an unconfirmed account cause more than 10 emails in any 24 hours, counting confirmation emails (the one sent at signup included), email changes (API-020) and partner invites together, whether or not the account withdrew the invite since. A request that would send another MUST change nothing and get **HTTP 429** with `code` `email_limit_reached`.

An unconfirmed account MUST NOT expire, since that would delete the logs of someone who only missed an email.

### API-010 `POST /signup`

The client MUST provide this request shape.

```js
{
  "email": "user@example.com",
  "turnstile_token": "opaque-string",
  "partner_invite_token": "opaque-string" | undefined,
  "password_auth": Base64,
  "password_salt": Base64,
  "pub_key": Base64,
  "encrypted_priv_key": Base64,
  "xwing_pub_key": Base64,
  "encrypted_xwing_priv_key": Base64,
  "name": "Name" | undefined,
  "email_digest_minutes_utc": Number | undefined,
  "newsletter_opt_in": Boolean | undefined,
  "timezone": "America/New_York" | undefined
}
```

A `passkey` MAY be sent in place of `password_auth`, `password_salt`, `encrypted_priv_key` and `encrypted_xwing_priv_key`, to make an account without a password (API-083):

```js
{
  "passkey": {
    "credential": RegistrationResponseJSON,
    "name": "iCloud Keychain" | undefined,
    "encrypted_priv_key": Base64,
    "encrypted_xwing_priv_key": Base64
  }
}
```

The request MUST carry either the four password fields or `passkey`, and the server MUST respond **HTTP 400** to one with both or neither. `credential` MUST answer a `signup` challenge (API-084), and the account MUST get the user ID that challenge reserved. The server MUST verify it as API-083 says, after the checks below and before creating anything, and MUST respond **HTTP 400** with `code` `passkey_invalid` if it fails, and **HTTP 409** with `code` `passkey_exists` if its credential ID is already stored. The account and its passkey MUST be created together or not at all.

A `verification_token` from a signup link emailed by an earlier version MAY be sent in place of `email` and `turnstile_token`. The account then gets the email that link was sent to, already confirmed. The server SHOULD reject an invalid `verification_token` with **HTTP 400**. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session.

Otherwise the server MUST check these in order, and create nothing if one fails:

1. It MUST verify `turnstile_token` with Cloudflare Turnstile. If it is missing or does not verify, or the server has no Turnstile secret configured, the server MUST respond **HTTP 403** with `code` `turnstile_failed`.
2. If the email has a permanent bounce (see API-056), it MUST respond **HTTP 422** with `code` `email_bounced`, whether or not a user exists at that email.
3. If a user at that email already exists, it MUST respond **HTTP 409** with `code` `account_exists`. This tells whoever asks that the address has an account. Turnstile keeps that from being done in bulk.

The server MUST compare and store `email` trimmed and lowercased.

The client MUST create both an X25519 and an X-Wing key pair (BATCH-005) and send both. The server MUST respond **HTTP 400** to a request without either X-Wing field.

The server SHOULD verify that `password_auth`, `password_salt`, `pub_key` and `xwing_pub_key` are all valid. It MUST respond **HTTP 400** to a public key that a device cannot seal a batch key to (BATCH-005), and change nothing: an X25519 key of small order, or an X-Wing key with an ML-KEM-768 coefficient that is not below 3329. It MUST also refuse an X-Wing key whose X25519 part is of small order, which a device would accept but which gets no protection from X25519.

The account's email MUST start unconfirmed (API-077), and the server MUST send it a confirmation email (API-078), unless `partner_invite_token` names a pending invite that was emailed to the same address, which confirms it. Any other `partner_invite_token` MUST be ignored. A failure to send the email MUST NOT fail the signup.

If `newsletter_opt_in` is `true`, the server SHOULD add the account's email to the newsletter list (see API-058) after creating the account. The row MUST be confirmed at once for an email that starts confirmed, and otherwise when the account's email is confirmed (API-017). An existing unconfirmed row for a confirmed email SHOULD become confirmed. The server MUST NOT add the email when `newsletter_opt_in` is absent or `false`, and MUST NOT resubscribe an address that has previously unsubscribed. A failure to add the email MUST NOT fail the signup.

The server MUST return a `refresh_token` cookie containing the refresh token.

If `timezone` is absent or is not a valid IANA time zone name, the server MUST use `UTC` instead and MUST NOT reject the signup.

The server MUST create an account for the user, with `settings.email_frequency` set to `weekly` and `settings.timezone` set to the provided `timezone`, and return **HTTP 200** with this shape.

```js
{
  "user": {
    "id": UUID,
    "email": "user@example.com",
    "email_verified": true | false,
    "name": "Name" | undefined
  }
}
```

### API-011 `POST /signup/validate`

This serves only signup links emailed by an earlier version (API-010).

The client MUST send a signup verification token.

```js
{
  "token": "opaque-string",
}
```

The server MUST respond **HTTP 400** if the token is invalid, expired, or an account already exists for its email.

The server MUST respond **HTTP 200** with the pending signup's email.

```js
{
  "email": "user@example.com"
}
```

### API-012 `POST /password-reset`

The client MUST send the email to request a password reset:

```js
{
  "email": "user@example.com"
}
```

If the account exists, the server SHOULD send a password reset email. It MUST NOT send any email to an address with no account, because this endpoint has no Turnstile check and could otherwise be used to send mail to anyone.

The reset email MUST also be sent to an account whose email is not confirmed (API-077).

The server SHOULD always respond with **HTTP 204**. It MUST look up the account and send the email only after responding, so that neither the response nor its timing reveals whether the account exists, and a failure to send MUST NOT change the response. It MUST NOT issue the token if the account's email changed after the lookup, since the link would go to the old address (API-017).

The server SHOULD rate limit this endpoint by client IP before looking up the account, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded.

### API-013 `POST /password-reset/validate`

The client MUST send a password-reset token.

```js
{
  "token": "opaque-string",
}
```

The server MUST respond **HTTP 400** if the token is invalid or not found. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session.

The server MUST respond **HTTP 200** with the account email.

```js
{
  "ok": true,
  "email": "user@example.com"
}
```

### API-014 `POST /password-reset/finalize`

The client MUST send the follow request data.

```js
{
  "token": "opaque-string",
  "password_auth": Base64,
  "password_salt": Base64,
  "pub_key": Base64,
  "encrypted_priv_key": Base64,
  "xwing_pub_key": Base64,
  "encrypted_xwing_priv_key": Base64
}
```

The client MUST create both key pairs and send both, as for `/signup`. The server MUST respond **HTTP 400** to a request without either X-Wing field, and change nothing.

The server SHOULD validate the `password_auth`, `password_salt`, `pub_key` and `xwing_pub_key` in the same way as `/signup`

The server MUST respond **HTTP 400** if the token is invalid or not found. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session.

The server MUST update the user with the new information, mark the email as confirmed, since the link was sent to it, and return **HTTP 204**.

In the same step as the new password, a reset MUST end every web session of the account and invalidate every outstanding `password_reset` and `email_change` token, so that nothing begun with the old password outlives it. Whoever holds a session may not be the person who reads mail at its address: someone else can have made the account before its email was confirmed (API-077). A reset MUST NOT remove the account's devices or partnerships, or end its device sessions, whether or not the email was confirmed before it. It MUST also delete every passkey of the account (API-083), since their copies of the private keys hold only the old key pairs.

Because the client cannot recover the old private keys without the old password, a reset replaces the user's key pairs, and the user loses the ability to decrypt batches wrapped for the old public keys. A client SHOULD warn the user of this before finalizing and SHOULD point a user who still knows their password to `POST /user/password` (see API-050) instead.

### API-015 `GET /user/login-material`

The client MAY send an email as a query param `?email=[email]`.

The server MUST return an indistinguishable response for existing and non-existing emails.

The server MUST NOT apply the shared per-IP rate limit to this endpoint, because every login calls it first and people sharing an IP would be locked out.

If the client did not provide an email, the server MUST respond (**HTTP 200**) with the current argon2 hashing parameters:

```js
{
  "params": HashParams
}
```

If the client did provide an email, the server MUST additionally respond with the salt for that user. It MUST provide a made up salt if the user does not exist. The made up salt MUST be an HMAC-SHA256 of the normalized email (trimmed and lowercased), keyed with the `LOGIN_SALT_SECRET` secret and truncated to `salt_length` bytes, so that repeating the request gives the same salt, as it does for a real account. The server MUST compute it for every email, before looking up the account. If the secret is not configured, the server MUST log an error and use a random salt rather than fail the request.

```js
{
  "password_salt": Base64,
  "params": HashParams
}
```

### API-016 `POST /login`

The client MUST send this request shape

```js
{
  "email": "user@example.com",
  "password_auth": Base64,
  "timezone": "America/New_York" | undefined,
  "xwing_pub_key": Base64 | undefined,
  "encrypted_xwing_priv_key": Base64 | undefined
}
```

Instead of `email` and `password_auth`, the client MAY sign in with a passkey (API-083):

```js
{
  "passkey": { "credential": AuthenticationResponseJSON },
  "timezone": "America/New_York" | undefined
}
```

The request MUST carry either `email` and `password_auth` or `passkey`, and the server MUST respond **HTTP 400** to one with both or neither. `credential` MUST answer a `login` challenge (API-084). The server MUST find the passkey by its credential ID and verify the response as API-083 says. If there is no such passkey or the check fails, the server MUST respond **HTTP 401** with `code` `invalid_credentials`. On success it MUST record when the passkey was used and continue as for a password login below. The X-Wing fields MUST be ignored with a passkey.

`xwing_pub_key` and `encrypted_xwing_priv_key` are a new X-Wing key pair (BATCH-005), the private key encrypted under the wrapping key of the password being used. On a successful login with both, the server MUST store the pair if the account has no X-Wing key, and otherwise MUST ignore it. It MUST NOT store anything from a failed login. It SHOULD validate `xwing_pub_key` in the same way as `/signup`. The release that adds these fields MUST end every existing web session of an account that has no X-Wing key, so that each of those users logs in again, and SHOULD do so once more after it has deployed, for sessions created by pages still running the old code. It MUST NOT revoke device sessions.

The server MUST check if the user exists and then check the `password_auth` against the database and return **HTTP 401** if it doesn't match.

The server MUST NOT refuse a login because the email is not confirmed (API-077).

If it matches, the server MUST send **HTTP 204** and set the `refresh_token` cookie. It MUST NOT create the session if the password was changed or reset, or the passkey was removed, while the login ran.

If `timezone` is a valid IANA time zone name, the server SHOULD save it as the user's `settings.timezone`. Otherwise the server MUST ignore it and MUST NOT reject the login.

On a successful login, if the user's email is on the newsletter list (see API-058) without a location, the server SHOULD fill in the location of this request. A failure to do so MUST NOT fail the login.

### API-017 `POST /email-verification/validate`

The client MUST provide a email token in the body.

```js
{
  "token": "opaque-string"
}
```

The server MUST return **HTTP 400** on an unknown or expired token. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session.

For an `email_verification` token, the client MUST also be signed in, with a **Web Token**, to the account the token belongs to. If it is not, the server MUST respond **HTTP 403** with `code` `sign_in_to_confirm`, change nothing and leave the token valid. Otherwise someone could sign up with another person's address, and that person's click would confirm it for them. The server MUST NOT open a session for this token, and MUST NOT confirm an address the account no longer has.

The server MUST mark the email as verified and, if it is a email change request, change the email. In the same step as an email change, the server MUST invalidate every outstanding `password_reset` and `email_change` token of the user, since a reset link went to the old address. An `email_change` token needs no session.

The server MUST respond with **HTTP 200**:

```js
{
  "email": "user@example.com",
  "purpose": "email_change" | "email_verification"
}
```

### API-078 `POST /email-verification/send`

The client MUST authenticate with a **Web Token**.

The server MUST send the user a confirmation email with a new `email_verification` token, linking to `/verify-email` (WEB-033) and saying that someone signed up with this address and that the mail can be ignored if it was not the reader. It MUST NOT contain the account's name, since whoever signed up chose that text and may have typed a stranger's address. The token MUST last 7 days. Sending one MUST invalidate the account's earlier ones, and of two sent at once exactly one MUST stay valid.

The server MUST rate limit this endpoint by client IP, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded. The daily limit of API-077 applies too.

The server MUST respond **HTTP 204**, including when the email is already confirmed, in which case it MUST send nothing. If the email was not sent because the address has a permanent bounce (see API-056), it MUST respond **HTTP 422** with `code` `email_bounced`.

### API-018 `POST /logout`

The client SHOULD authenticate with a **Web Token**, in the `refresh_token` cookie or the Authorization header (see API-003).

The server MUST invalidate every session the request names this way and clear the refresh_token. It MUST NOT invalidate a device session.

The server MUST respond with **HTTP 204**, including when the request carries no valid Web Token, so that a client can always finish logging out. If it cannot invalidate a session the request names, it MUST still clear the refresh_token and MUST respond **HTTP 500**, because that session is still valid.

### API-019 `GET /user`

The client MUST authenticate with a **Web Token**.

The server MUST return the currently authenticated user.

```js
User;
```

### API-020 `PATCH /user`

The client MUST authenticate with a **Web Token**.

The client MUST provide a request in this shape.

```js
{
  "email": "new@example.com" | undefined,
  "current_password_auth": Base64 | undefined,
  "passkey_check": { "credential": AuthenticationResponseJSON } | undefined,
  "name": "New Name" | undefined,
  "settings": {
    "email_frequency": "none" | "alerts-only" | "daily" | "weekly" | undefined,
    "timezone": "America/New_York" | undefined
  } | undefined,
  "dns_filter_domain": "example.net" | null | undefined
}
```

`dns_filter_domain` names the domain the user blocks in their DNS filter, which all their devices resolve to check that the filter is in use (CORE-029). The server MUST trim and lowercase it, and MUST respond **HTTP 400** and change nothing unless it is a plain domain name of at most 253 characters with at least one dot and no scheme, port, path or whitespace. It MUST also respond **HTTP 400** for the check's control domains (CORE-029) and their subdomains, since no filter is meant to block them. Before saving a domain that differs from the current one, the server MUST request `https://<domain>/` without following redirects, and MUST respond **HTTP 400** and change nothing unless that gets an HTTP response, of any status, over a valid certificate within 5 seconds: a device counts a domain without such a website as blocked (CORE-029), so the check would never alert. `null` MUST clear it.

If the request clears a set `dns_filter_domain` or replaces it with a different one, the server MUST immediately email every accepted watcher, naming the previous domain and any new one, using the same immediate-alert delivery as a tamper alert (skipping watchers whose `email_frequency` is `none`). Setting a domain where none was set, or sending the current one again, MUST NOT email. A failure to send MUST NOT fail the request, and a failure for one watcher MUST NOT keep the others from being emailed. The alert does not wait for a device to pick up its settings (CORE-029), so turning the check off and back on between two device checks is still reported.

If `settings.timezone` is not a valid IANA time zone name, the server MUST return **HTTP 400** and change nothing.

The server MUST NOT change `pub_key`, `encrypted_priv_key`, `xwing_pub_key` or `encrypted_xwing_priv_key` through this endpoint, since a web session alone is not proof of the password (see API-050 and API-016).

A request whose `email` differs from the current one MUST prove that the user is present with exactly one of `current_password_auth`, derived as for `POST /user/password` (API-050), or `passkey_check`, answering a `reauth` challenge (API-084) with one of the account's passkeys. If that proof is missing or fails, or the password changes or that passkey is removed before the `email_change` token is issued, the server MUST respond **HTTP 403** with `code` `incorrect_password` and change nothing, since whoever controls the email can reset the password (API-012). It MUST NOT use **HTTP 401** for this. The server MUST ignore both when the email does not change. The server SHOULD limit how often a user may call this endpoint.

When it accepts such a request, the server SHOULD email the current address that a change was asked for, if that address is confirmed. It MUST do so before it emails the new address, so that a client that hangs up cannot get the link without the warning. The email names the new address and says how to stop the change. The server MUST send it whether or not the new address is in use, so that it does not tell the requester which. A failure to send it MUST NOT fail the request.

The server SHOULD NOT change the email, instead it should send an `email_change` token to the new email address. If the email address is being used by an existing account, it MUST return the same response, but send a "Email already in use." email to the new email. For an unconfirmed account the daily limit of API-077 applies to both.

The server SHOULD always update all the other fields in the database.

The server MUST return this response shape.

```js
{
  "ok": true,
  "email_verification_required": true | undefined,
  "pending_email": "new@example.com" | undefined,
  "email_bounced": true | undefined
}
```

The server MUST set `email_bounced` when the email to the new address was not sent because it has a permanent bounce (see API-056). It MUST do so whether or not the address is in use, so that the answer does not tell the requester which.

### API-021 `DELETE /user?confirm_email=[email]`

The client MUST be authenticated with a **Web Token**.

The client MUST send the user's email in the query. The server SHOULD respond with **HTTP 400** if the email does not match.

If the email matches, the server SHOULD permanently delete the account. The server SHOULD delete all devices, batches, sessions, and tokens. The server SHOULD NOT delete the batch data in R2, instead it should be deleted by the normal 30 day cycle.

### API-050 `POST /user/password`

The client MUST authenticate with a **Web Token** and send

```js
{
  "current_password_auth": Base64,
  "password_auth": Base64,
  "password_salt": Base64,
  "encrypted_priv_key": Base64,
  "encrypted_xwing_priv_key": Base64 | undefined
}
```

In place of `current_password_auth`, the client MAY send `"passkey_check": { "credential": AuthenticationResponseJSON }`, answering a `reauth` challenge (API-084) with one of the account's passkeys. An account with no password (API-083) MUST use it, and this is how such an account adds a password. The request MUST carry exactly one of the two. A `passkey_check` that fails as API-083 says, or whose passkey is removed before the new password is stored, MUST get the same answer as a wrong `current_password_auth`.

`current_password_auth` MUST be derived from the current password and the user's current salt, as for `POST /login`. `password_auth`, `encrypted_priv_key` and `encrypted_xwing_priv_key` MUST be derived from the new password and the new `password_salt`, using the current `HashParams`.

The client MUST keep the user's existing key pairs: `encrypted_priv_key` MUST be the user's current private key, re-encrypted under the new wrapping key, and for an account with an X-Wing key the client MUST send `encrypted_xwing_priv_key`, the current X-Wing private key re-encrypted in the same way. This keeps batches wrapped for the user's public keys readable. Before sending, the client SHOULD confirm for each private key that the current password, or the passkey's wrapping key, decrypts the stored value and that the result matches its public key.

The server MUST return **HTTP 403** if `current_password_auth` does not match. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session. The server SHOULD validate `password_auth`, `password_salt` and `encrypted_priv_key` in the same way as `/signup`. The server MUST NOT change `pub_key` or `xwing_pub_key`.

If the account has an X-Wing key and the request has no `encrypted_xwing_priv_key`, as from an older client, the server MUST reject the request and change nothing, because that private key would stay under the old password and be lost. It MUST NOT use **HTTP 401** for this.

On success, the server MUST:

- update the password hash, salt, hash params version, `encrypted_priv_key` and, for an account with an X-Wing key, `encrypted_xwing_priv_key` together;
- revoke every other web session of the user, keeping the session that made the request;
- invalidate any outstanding password-reset and `email_change` tokens for the user.

The server MUST NOT revoke device sessions.

The server SHOULD email the user that their password changed. A password change leaves the account's passkeys working, so for an account with any, the email MUST name them and say that they can still sign in. Email delivery MUST be best-effort: a failure to send MUST NOT fail the request.

The server MUST respond **HTTP 204**.

## API-083 Passkeys

An account MAY have passkeys (WebAuthn credentials) as well as, or instead of, a password. A passkey both signs the user in and unlocks their private keys, by way of the WebAuthn PRF extension:

- The client MUST evaluate PRF with the fixed input `SHA-256("virtue-initiative passkey prf v1")` and derive the passkey's wrapping key as HKDF-SHA256 over the PRF output, with an empty salt and the info `passkey-key`. It encrypts each private key under that key in the same way as under the password wrapping key (API-002).
- The client MUST NOT send the PRF output, or the wrapping key, to the server. The server MUST refuse a credential whose `clientExtensionResults` carry PRF results, as failing the checks of this section. A passkey whose authenticator gives no PRF output MUST NOT be added.
- Each passkey holds its own copy of the private keys (`Passkey` in API-002). The password's copy stays on the user.

The relying party ID MUST be the host of `APP_URL`, and the server MUST accept a response only from the origin of `APP_URL`. Changing either makes every existing passkey stop working.

The server MUST verify each WebAuthn response against a challenge it issued (API-084) for the same purpose, which it MUST then consume, so that each challenge is used at most once. It MUST require user verification, and MUST ask for no attestation (`none`). For an authentication response it MUST check the signature with the stored public key, MUST check that the user handle, when present, is the passkey's account, and MUST refuse a signature counter that is not greater than the stored one, unless both are zero. On success it MUST store the new counter.

The server MUST store for each passkey its credential ID, public key, counter, transports, whether it is backed up, its name, its two encrypted private keys, and when it was created and last used. A credential ID MUST belong to at most one passkey. An account MUST have at most 20 passkeys.

An account made with a passkey has no password: its `password_hash` MUST match no `password_auth`, and it MUST still have a random `password_salt`, so that API-015 answers for it as for any other account. It gains a password through API-050. There is no way to remove a password.

An account MUST always keep at least one way to sign in: a password or a passkey.

### API-084 `POST /passkey/challenge`

The client MUST send

```js
{
  "purpose": "signup" | "login" | "add" | "reauth",
  "email": "user@example.com" | undefined,
  "name": "Name" | undefined
}
```

`add` and `reauth` MUST be authenticated with a **Web Token**; the server MUST answer them **HTTP 401** without one. `signup` MUST carry `email`, which the server uses only to label the passkey in the user's password manager, with `name` as its display name when given. The server MUST rate limit `signup` and `login` by client IP, and every purpose per account where there is one, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded.

The server MUST create a random challenge of at least 32 bytes, store its hash with the purpose and, for `add` and `reauth`, the account, and return **HTTP 200** with

```js
{
  "options": PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON
}
```

- `signup` and `add` MUST return creation options requiring a resident key and user verification. For `signup`, the server MUST reserve a new user ID, store it with the challenge and use it as the WebAuthn user ID. For `add`, the user ID MUST be the account's ID, the label its email, and `excludeCredentials` its passkeys.
- `login` MUST return request options with no `allowCredentials`, so that the browser offers every passkey it has for this site.
- `reauth` MUST return request options whose `allowCredentials` are the account's passkeys. The server MUST respond **HTTP 409** with `code` `no_passkeys` if it has none.

A challenge MUST expire 5 minutes after it is created, and the server SHOULD delete expired challenges hourly.

### API-085 `POST /passkey`

Adds a passkey to the account. The client MUST be authenticated with a **Web Token** and send

```js
{
  "credential": RegistrationResponseJSON,
  "name": "iCloud Keychain" | undefined,
  "encrypted_priv_key": Base64,
  "encrypted_xwing_priv_key": Base64 | undefined,
  "current_password_auth": Base64 | undefined,
  "passkey_check": { "credential": AuthenticationResponseJSON } | undefined
}
```

`credential` MUST answer an `add` challenge (API-084) issued to this account. The request MUST prove that the user is present with exactly one of `current_password_auth`, derived as for API-050, or `passkey_check`, answering a `reauth` challenge with one of the account's passkeys. The server MUST respond **HTTP 403** with `code` `incorrect_password` if that proof fails, or its passkey is removed before the new one is stored, and MUST NOT use **HTTP 401** for it.

`encrypted_priv_key` and `encrypted_xwing_priv_key` MUST be the account's current private keys, encrypted with the new passkey's wrapping key (API-083). The client SHOULD confirm that each decrypts and matches its public key before sending. For an account with an X-Wing key the request MUST carry `encrypted_xwing_priv_key`, and otherwise the server MUST ignore it.

The server MUST respond **HTTP 400** with `code` `passkey_invalid` if `credential` fails the checks of API-083, **HTTP 409** with `code` `passkey_exists` if its credential ID is already stored, and **HTTP 409** with `code` `passkey_limit` if the account already has 20 passkeys. If `name` is absent or blank, the server SHOULD name the passkey after its provider when it knows the authenticator's AAGUID, and MUST otherwise name it "Passkey". If the account's password or keys changed after the proof was checked, for example by a reset (API-014), the server MUST NOT store the passkey and MUST respond **HTTP 409** with `code` `stale_key_material`. On success it MUST store the passkey and respond **HTTP 200** with the new `Passkey` (API-002).

The server SHOULD email the user that a passkey was added, with its name and how to remove it. Email delivery MUST be best-effort: a failure to send MUST NOT fail the request.

### API-086 `PATCH /passkey/:id`

The client MUST be authenticated with a **Web Token**, and the server MUST rate limit this endpoint, API-085 and API-087 per account, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded. The client MUST send `{ "name": "iCloud Keychain" }`, which MUST be 1 to 100 characters after trimming. The server MUST respond **HTTP 404** with `code` `passkey_not_found` unless the passkey belongs to the account. Otherwise it MUST store the trimmed name and respond **HTTP 204**.

### API-087 `DELETE /passkey/:id`

The client MUST be authenticated with a **Web Token**. The server MUST respond **HTTP 404** with `code` `passkey_not_found` unless the passkey belongs to the account, and **HTTP 409** with `code` `last_sign_in_method` if it is the account's only way to sign in (API-083). Two requests at once MUST NOT together remove the last one.

On success the server MUST, in one step, delete the passkey, revoke every other web session of the user, keeping the session that made the request, invalidate any outstanding `email_change` token, which the passkey may have confirmed (API-020). It MUST then respond **HTTP 204**. It MUST NOT revoke device sessions.

## API-022 Partners

### API-023 `POST /partner`

The client MUST authenticate with a **Web Token** and send

```js
{
  "email": "partner@example.com",
  "replace_id": UUID | undefined
}
```

The server SHOULD send a partner request email to the provided email address. If the user's own email is not confirmed, the invite MUST say so, and the daily limit of API-077 applies.

The server MUST compare and store `email` trimmed and lowercased. If it is the user's own email, the server MUST respond **HTTP 400**.

If `replace_id` is provided, it MUST name a partnership the user owns that has not been accepted, otherwise the server MUST respond **HTTP 404**. The server MUST delete that partnership and end its invite token before creating the new one. This is how a failed invite is resent.

The server SHOULD then respond **HTTP 200**

```js
{
  "id": UUID,
  "status": "pending" | "invite_failed"
}
```

`invite_failed` means the invite was not sent because the email has a permanent bounce (see API-056).

### API-024 `POST /partner/validate`

To get the information about an invite (often before signing up), the client MUST send.

```js
{
  "token": "opaque-string"
}
```

The server MUST return **HTTP 400** for an invalid or unknown token, including the token of an invite that was withdrawn. It MUST NOT use **HTTP 401** for this, since clients treat a 401 as an expired session.

For a correct token, server MUST return **HTTP 200**.

```js
{
  "ok": true,
  "partnership_id": UUID,
  "owner": {
    "id": UUID,
    "email": "owner@example.com",
    "name": "Owner Name" | undefined
  }
}
```

### API-025 `POST /partner/accept`

The client MUST be authenticated with a **Web Token** and send

```js
{
  "token": "opaque-string"
}
```

The server MUST respond **HTTP 409** if the caller is the one who sent the invite.

If the caller's email is not confirmed and is the address the invite was sent to, the server MUST mark it as confirmed, because the token reached that address.

The server MUST finalize the partnership and return **HTTP 200**:

```js
{
  "id": UUID
}
```

### API-026 `GET /partner`

The client MUST be authenticated with a **Web Token.**

The server MUST collect the lists of partners for the user and return **HTTP 200** with the below shape:

```js
{
  "watching": PartnerInfo[],
  "watchers": PartnerInfo[]
}
```

### API-027 `DELETE /partner/:id`

The client MUST be authenticated with a **Web Token**.

The id MUST be a valid partnership ID.

The server MUST respond **HTTP 404** if the partnership does not exist or the caller is not a party to it.

The server MUST delete the partnership and notify the other user.

The server MUST respond **HTTP 204**.

## API-043 Locked passwords

A locked password lets a user (the owner) store a secret they don't want easy access to themselves, e.g. a Screen Time passcode. Reading it is treated as a red flag: the entry is permanently marked accessed and every accepted watcher is emailed immediately, without exposing the value to them. Watchers otherwise have no visibility into it at all.

The value MUST be end-to-end encrypted the same way batch keys are (see `access_keys`), sealed with HPKE for one of the owner's own public keys using that key's suite (BATCH-005). The length of a sealed value does not identify the suite, so each entry MUST record it as `suite`, `"x25519"` or `"xwing"`. Entries stored without one are `"x25519"`. A client MUST seal a new entry with `xwing` when the account has an X-Wing key.

This is for short secrets, not file storage. The server MUST reject `label` over 100 characters and `wrapped_value` over 2560 Base64 characters with **HTTP 400**. This leaves room for at least 720 plaintext bytes once the HPKE overhead of either suite is subtracted.

### API-044 `POST /locked-password`

The client MUST authenticate with a **Web Token**.

The client MUST send:

```js
{
  "label": "Screen Time passcode",
  "wrapped_value": Base64, // HPKE-sealed for the caller's own public key
  "suite": "x25519" | "xwing" | undefined // absent means "x25519"
}
```

The server MUST store the entry against the caller as owner and respond **HTTP 200**:

```js
{
  "id": UUID
}
```

### API-045 `GET /locked-password`

The client MUST authenticate with a **Web Token**.

The server MUST return every entry the caller owns, including soft-deleted ones (the client decides how to display them). The server MUST NOT include `wrapped_value` in this list.

```js
// array of:
{
  "id": UUID,
  "label": "Screen Time passcode",
  "created_at": DateTime,
  "accessed_at": DateTime | null,
  "deleted_at": DateTime | null
}
```

### API-046 `POST /locked-password/:id/reveal`

The client MUST authenticate with a **Web Token**. The caller MUST be the entry's owner, else **HTTP 404**.

The server MUST respond **HTTP 200**:

```js
{
  "wrapped_value": Base64,
  "suite": "x25519" | "xwing",
  "accessed_at": DateTime | null
}
```

If `accessed_at` was previously null, the server MUST permanently set it to now (no endpoint may clear it) and MUST immediately email every accepted watcher that this password was accessed, naming it by its `label` but never including its value, using the same immediate-alert delivery as a tamper alert (skipping watchers whose `email_frequency` is `none`).

### API-047 `DELETE /locked-password/:id`

The client MUST authenticate with a **Web Token**. The caller MUST be the entry's owner, else **HTTP 404**.

The server MUST soft-delete the entry by setting `deleted_at` to now and respond **HTTP 204**. The server SHOULD hard-delete any entry whose `deleted_at` is more than 7 days old.

### API-048 `POST /locked-password/:id/restore`

The client MUST authenticate with a **Web Token**. The caller MUST be the entry's owner, else **HTTP 404**.

The server MUST null out `deleted_at` and respond **HTTP 204**.

### API-049 `DELETE /locked-password/:id/permanent`

The client MUST authenticate with a **Web Token**. The caller MUST be the entry's owner, else **HTTP 404**.

The server MUST hard-delete the entry regardless of its current `deleted_at` and respond **HTTP 204**.

## API-028 Device Management

### API-029 `GET /device`

The client MUST be authenticated with a **Web Token**.

The server MUST set each device's `last_batch_at` to the `end_time` of the batch the server stored most recently for the device, or `null` when it has none. A batch is deleted 30 days after it is received (API-038), so a device silent for longer has none.

The server MUST report `status` as `logged_out` for a logged-out device, `online` when `last_batch_at` is within the last 2 hours, and `offline` otherwise. A device uploads a batch about once an hour while it is monitoring, so this window tolerates one missed upload.

The server SHOULD return **HTTP 200** plus a list of all the devices that a user can view. Each device MUST include its `dns_filter_disabled` (see API-030).

```js
Device[]
```

### API-030 `PATCH /device/:id`

The client MUST be authenticated with a **Web Token** and send

```js
{
  "name": "New Device Name" | undefined,
  "dns_filter_disabled": true | false | undefined
}
```

At least one field MUST be present. `dns_filter_disabled: true` turns the DNS filter check (CORE-029) off for this device only, for example a work laptop with its own DNS; `false` turns it back on. It MUST be `false` for a new device.

If the request turns `dns_filter_disabled` from `false` to `true` while the owner has a `dns_filter_domain` (API-020), the server MUST immediately email every accepted watcher, naming the device, with the same delivery as the API-020 alert. Turning it back to `false`, or sending the current value again, MUST NOT email.

The server MUST respond **HTTP 404** if the device does not exist or is not owned by the user.

On success, the server MUST respond with **HTTP 204**.

### API-031 `DELETE /device/:id`

The client MUST be authenticated with a **Web Token**.

The server SHOULD return **HTTP 404** if the device does not exist or is not owned by the user.

The server SHOULD delete the device with the stored batches and email the owner and watchers.

On success, the server SHOULD return `204 No Content`.

### API-079 Device links

A device signs in without a password by way of a **device link**. The device asks for one (API-080) and shows the user its `user_code` or opens its page, the user approves it in a browser signed in to their account (API-081, API-082), and the device then registers with its `device_code` (API-035).

- `device_code` is a secret opaque string that only the device holds. The server MUST store only its hash.
- `user_code` is what a person can type. It MUST be 8 letters drawn at random from `BCDFGHJKLMNPQRSTVWXZ`, shown as two groups of four joined by a hyphen. The server MUST read it without regard to case, spaces or hyphens.
- A link MUST expire 30 minutes after it is created, and the server SHOULD delete expired links hourly.
- A link MUST register at most one device, under the name and platform it was created with, since those are what its approver was shown.

A link gives its approver's account a device, and gives the device nothing but what API-035 returns: a device token and public keys. It MUST NOT give the device access to anything the account can read.

### API-081 `GET /device/link/:user_code`

The client MUST be authenticated with a **Web Token**.

The server MUST rate limit this endpoint and API-082 per account, so that nobody can find a waiting code by guessing, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded. The limit is 60 requests per 60 seconds.

The server MUST respond **HTTP 404** with `code` `link_not_found` if no unexpired link has that code, or another account has approved it.

Otherwise the server MUST return **HTTP 200** with

```js
{
  "name": "My Laptop",
  "platform": "linux",
  "approved": true | false
}
```

### API-082 `POST /device/link/:user_code/approve`

The client MUST be authenticated with a **Web Token**.

The server MUST respond **HTTP 404** with `code` `link_not_found` in the same cases as API-081.

Otherwise the server MUST tie the link to the caller's account and respond **HTTP 204**. Approving a link again from the same account MUST respond **HTTP 204** and change nothing. Two accounts MUST NOT both be told that they approved one link.

## API-032 Data

### API-033 `GET /data`

The client MUST be authenticated wit ha **Web Token**

The client MAY send `?since=DateTime` to only receive batches since that time.

The server MUST collect the user, partners, and batches and return them in this shape.

```js
{
  "batches": BatchData[],
  "watching": PartnerInfo[],
  "watchers": PartnerInfo[],
  "user": User,
}
```

The server SHOULD filter the batches to only include batches the user can decrypt. A batch whose stored `access_keys` cannot be decoded MUST be left out of the response and logged. `access_keys` stored by an earlier version as JSON MUST still be served.

The server MUST only return batches where `created_at > since`.

## API-034 Device Only

The server MUST rate limit `GET /d/device` and `POST /d/batch` per authenticated device, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded. The limit is 60 requests per 60 seconds, and one device's requests MUST NOT count against another's.

### API-080 `POST /d/link`

Requires no authentication. The client MUST send

```js
{
  "name": "My Laptop",
  "platform": "linux"
}
```

The server MUST rate limit this endpoint by client IP, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded.

The server MUST create a device link (API-079) and return **HTTP 200** with

```js
{
  "device_code": "opaque-string",
  "user_code": "WDJB-MJHT",
  "link_url": "https://app.virtueinitiative.org/link?code=WDJB-MJHT",
  "signup_url": "https://app.virtueinitiative.org/signup?to=%2Flink%3Fcode%3DWDJB-MJHT",
  "enter_url": "https://app.virtueinitiative.org/link",
  "expires_at": DateTime,
  "poll_interval_seconds": 3
}
```

`link_url` signs the device in with an existing account, `signup_url` does so with a new one, and `enter_url` is where the code can be typed on another device (WEB-076). Each MUST be under this server's web app URL (API-007).

### API-035 `POST /d/device`

The client MUST send

```js
{
  "device_code": "opaque-string", // from API-080
  "app_transaction_id": "..." | undefined,
  "device_id": UUID | undefined // the id this install was given when it last signed in
}
```

The device is registered under the name and platform of its link (API-079). The server MUST ignore a `name` or `platform` sent with a `device_code`.

`app_transaction_id` is the App Store app transaction ID of the app that registers the device. Only an App Store client sends it. The server MUST store it with the device so `RESCIND_CONSENT` can find the device (see API-072).

The server MUST register the device for the account that approved the link (API-082), and create a long lived refresh token. Until then it MUST NOT register a device, and MUST respond:

- **HTTP 409** with `code` `link_pending` while the link is waiting for approval. The client SHOULD ask again after `poll_interval_seconds`.
- **HTTP 400** with `code` `link_expired` if the code is unknown or expired, or if its device has since signed out (API-037) or been deleted (API-031).

A reply can be lost on its way, so until the link expires the same `device_code` MUST get the same device again, with a new refresh token in place of the earlier one. Asking again MUST NOT create another device or send a second email about its return, but MUST send the one an interrupted request did not get to. A request that is still running when the client asks again MUST NOT revoke the token the later request gets.

Instead of `device_code`, clients before version 0.1.12 send `"email"`, `"password_auth"`, `"name"` and `"platform"`. The server MUST accept these, MUST validate them as `POST /login` does, and MUST respond **HTTP 400** to a request that has neither form. Like `POST /login`, it SHOULD fill in a missing newsletter location either way.

If `device_id` names a device owned by the account signing in, whether or not API-037 soft-deleted it, the server MUST restore that device instead of creating one: it clears `deleted_at`, revokes every session the device had when the request arrived (so only the new install can use it), issues a new refresh token, and updates the name, platform, version and `app_transaction_id` as a new registration would (so the `app_transaction_id` sent replaces the stored one, and none sent clears it). The reply is the same, and the device keeps its id, its batches and its settings, such as the DNS filter check. Any other `device_id` (unknown, malformed, or another account's) MUST be ignored and a new device created, never an error. A client that sends none behaves as before. Because the sign-in and the ownership check both pass first, the id is not a secret.

When it restores a device, the server SHOULD email the owner and the owner's accepted watchers (skipping watchers whose `email_frequency` is `none`) that the device signed back in. The email says how long it was away: when it signed out (`deleted_at`) if it was signed out, otherwise when it last uploaded a batch, which is the case of a client that lost its state file. Delivery MUST be best-effort: a failure to send MUST NOT fail the request. The reply MUST NOT wait for the emails, which could delay it past the client's timeout.

It should also return the device settings (see `GET /d/device`)

The server MUST store the client's version from the `X-Virtue-Version` header (API-068) on the new or restored device, or none when the header is absent or not a valid version.

On success, it must return **HTTP 200** with

```js
{
  "token": DeviceRefreshToken,
  "email": "user@example.com", // the account the device was registered for
  "settings": DeviceSettings
}
```

### API-036 `GET /d/device`

The client MUST be authenticated with a **Device Token**.

If the device no longer exists, the server MUST respond **HTTP 404** with `code` `device_not_found` (API-075).

The server MUST return **HTTP 200** with

```js
DeviceSettings;
```

A client fetches its settings first thing whenever it starts (CORE-005), so this is where a version change after an update usually shows up. The server MUST store the client's version (API-068) on the device when it differs from the stored one, and MUST NOT write to the device when it is the same or the header is absent or not a valid version. `POST /d/batch` MUST store it the same way, since a client that starts offline may not fetch its settings again until it next starts. A failure to store the version MUST NOT fail either request.

### API-037 `POST /d/logout`

The client MUST be authenticated with a **Device Token**.

The server MUST revoke the device token and soft-delete the device.

Because a logout removes a device from monitoring, the server SHOULD email the owner and the owner's accepted watchers (skipping watchers whose `email_frequency` is `none`) that the device logged out. Email delivery MUST be best-effort: a failure to send MUST NOT fail the request.

On success, the server MUST respond with **HTTP 204**

### API-038 `POST /d/batch`

The client MUST send a multipart form request:

- `metadata`: JSON
  - ```js
    {
      "start_time": DateTime,
      "end_time": DateTime,
      "start_seq": positive int | undefined, // ignored (API-038)
      "end_seq": positive int | undefined, // ignored (API-038)
      "access_keys`: {
        "<user_id UUID>": Base64 // hpke_key
      },
      "event_counts": {
        "total": non-negative int,
        "high": non-negative int,
        "medium": non-negative int,
        "screenshot": non-negative int,
      },
      "notifications": [
        {
          ts: DateTime,
          type: 'system_event',
          risk: 0.7,
          title: 'Device reported system event.' | undefined,
          details: '...' | undefined
        }
      ]
    }
    ```
- `file`: encrypted batch blob

The server MUST upload the file to object storage and store the metadata in the database.

If the device no longer exists when the batch is stored, the server MUST NOT keep the batch or its object, and MUST respond **HTTP 404** with `code` `device_not_found` (API-075).

The batch row's `end_hash` column no longer holds anything. The server MUST write an empty value there until a later release drops the column.

The server MUST NOT check a batch against any other state, and MUST NOT respond with a conflict, so a batch whose response the device never got is stored a second time on the retry and shows as duplicate events. Clients before version 0.1.11 send `start_seq`, `end_seq` and so on from the hash server they used to depend on. The server MUST accept them, and MUST ignore them and any other unknown field of `metadata`. A client MUST NOT need them.

For each entry in `notifications`, the server MUST immediately email a tamper alert to every accepted watcher of the device's owner, whatever the entry's `risk`. The alert names the device and uses the entry's `title` and `details`; `title` defaults to `Device reported <type>.` with underscores in the type replaced by spaces. The server MUST NOT send the alert to a watcher whose `email_frequency` is `none` or whose email is unverified. `risk` is required on every entry. A failure to send an alert MUST NOT fail the upload.

The server MUST clamp an `end_time` later than the time it received the batch to that time, and a `start_time` later than the resulting `end_time` to it, and SHOULD log a warning when it does. Both come from the device clock, and a batch is uploaded after the period it covers.

The server SHOULD store the current major version in the database alongside the encrypted batch (for versioning the encrypted batch).

The server SHOULD NOT store a batch's `url`. It MUST derive the `url` from the batch's stored version, its owner and its `id`, so that a later change to the object storage layout leaves batches uploaded under an earlier version resolving to where they were stored.

The server MUST delete a batch's database row once its `created_at` is more than 30 days old, on the daily scheduled job, so a row can outlive 30 days by up to a day. A batch created exactly 30 days ago MUST be kept. The batch's object in object storage expires on its own after 30 days.

The server MUST return **HTTP 200** with the device's refreshed settings alongside the created batch:

```js
{
  "id": UUID,
  "start_time": DateTime,
  "end_time": DateTime,
  "url": "https://.../user/.../batches/...enc",
  "settings": DeviceSettings
}
```

### API-076 `POST /hash`

This endpoint exists only for clients before version 0.1.11, which send a hash of every event to the address in `hash_base_url` (the DeviceSettings in API-002) before they put the event in a batch, and stall if the request fails. The server MUST answer every `POST /hash` with **HTTP 200** and an empty body, whatever the request carries, including a missing or expired bearer token, and MUST NOT read, check or store anything from it. It MUST NOT answer 401, 409 or any error, because a client treats those as a reason to retry and refresh its token, and a 409 as a sequence to catch up. It MUST NOT be rate limited.

The server MUST set `hash_base_url` to the address the request reached it at, which is its origin plus the base path when the request used one, so that a client of a self-hosted server sends its hashes there and not to the one built into the client. Versions 0.1.11 and later send nothing to this endpoint and ignore `hash_base_url` and `hash_token`.

The server MAY remove this endpoint, `hash_base_url` and `hash_token` once no client older than 0.1.11 is in use.

## API-039 Other

### API-040 `GET /r2/*`

This forwards to R2. Only used in dev. The server MUST serve it only when the `DEV_R2_ROUTE` variable is `true`, which only a local dev environment sets. Otherwise it MUST respond **HTTP 404**.

### API-041 `POST /email/sns`

The server MUST handle AWS SNS webhooks for the topics listed in `SNS_TOPIC_ARNS`, a comma-separated list of topic ARNs.

The server MUST reject a request with **HTTP 400** if the body is not an SNS message, and with **HTTP 403** if:

- `TopicArn` is not in `SNS_TOPIC_ARNS` (an unset or empty list rejects every request)
- `SigningCertURL` is not an HTTPS URL on an `sns.<region>.amazonaws.com` host
- the SNS message signature (`SignatureVersion` `1` or `2`) does not verify against that certificate

The server SHOULD fetch each `SigningCertURL` only once and reuse the certificate. The server MUST check `TopicArn` and the `SigningCertURL` host before fetching the certificate, and MUST NOT fetch `SubscribeURL` or act on the message until the signature has verified.

The server MUST confirm the subscription (`SubscriptionConfirmation`) by fetching `SubscribeURL`, and MUST reject the request with **HTTP 403** if that is not an HTTPS URL on an `sns.<region>.amazonaws.com` host.

The server MUST record every recipient of a `Bounce` notification as an email bounce (see API-056). It SHOULD mark users at a permanently bounced email as bounced and unverified. A temporary bounce MUST NOT mark a user unverified.

The server SHOULD process `Complaint` notifications by marking the users' emails as unverified, except for a complaint about a newsletter (mail sent through the `newsletter` SES configuration set).

The server MUST mark every permanently bounced and every complaining address as unsubscribed on the newsletter list (see API-060). A failure to do so MUST NOT fail the request.

For an accepted message the server MUST respond **HTTP 200** with this shape.

```js
{ "ok": true, "subscribed": true }   // SubscriptionConfirmation
{ "ok": true, "updated": Number }    // Bounce/Complaint notification
{ "ok": true }                        // ignored event
```

### API-056 Email bounces

The server MUST keep a record of each bounce with this shape.

```js
{
  "id": UUID,
  "email": "user@example.com",
  "bounced_at": DateTime,
  "reason": "permanent" | "temporary"
}
```

A `Bounce` notification with `bounceType` `Permanent` is `permanent`. Any other `bounceType` is `temporary`.

Every email token MUST have a nullable reference to an email bounce. A token with a bounce is one whose email was not delivered. The token itself stays valid.

When the server sends an email for an email token, it SHOULD tag the message with the token's id, so a later `Bounce` notification can be matched to that token. On a bounce, the server MUST set the bounce on the token the notification names. On a permanent bounce, it MUST also set the bounce on every other unconsumed token for that email that has none.

The server MUST NOT send any email to an address that has a permanent bounce. If that email was for an email token, the server MUST instead set that bounce on the token immediately.

The server SHOULD delete an email's bounces when a `signup` or `email_change` token for that email is consumed, or when it is confirmed (API-077), since that proves the address receives mail.

### API-072 `POST /app-store/notifications`

The server MUST accept App Store Server Notifications V2, which Apple sends as

```js
{ "signedPayload": JWS }
```

The server MUST reject a request with **HTTP 400** if the body is not this shape, and with **HTTP 403** if the JWS does not verify. A JWS verifies only if:

- its `alg` is `ES256` and its `x5c` header holds exactly three certificates
- the SHA-256 of the last certificate is the fingerprint of Apple Root CA - G3 (`63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179`)
- the first certificate is signed by the second and the second by the third
- the first certificate carries the extension OID `1.2.840.113635.100.6.11.1` and the second `1.2.840.113635.100.6.2.1`
- every certificate is valid at the payload's `signedDate` (an app transaction, which may have none, uses its `receiptCreationDate`, or the current time when it has neither)
- the JWS signature verifies against the first certificate's key

Tests and local development MAY pin a different root through the `APP_STORE_ROOT_SHA256` binding. The server MUST honor it only for a request whose host is `localhost`, `127.0.0.1` or `[::1]`, so a deployed server pins Apple's root even when the binding is set. A deployed Worker MUST NOT set it, and the deploy check MUST fail if it is set.

The server MUST ignore a notification whose bundle ID is not the iOS app's, and MUST respond **HTTP 200** to every notification type it does not act on, since Apple retries any other status.

The server MUST also ignore a notification whose `signedDate` is missing, more than 10 days in the past (Apple retries an unacknowledged notification for about a week) or more than 5 minutes in the future. It MUST ignore one whose environment (`appData.environment`) is not the deployment's, which the `APP_STORE_ENVIRONMENT` binding names: `Production` for the production deployment and `Sandbox` for staging and local development. When the binding is unset, it MUST act on no notification.

For `RESCIND_CONSENT`, which Apple sends when a parent or guardian withdraws consent for a minor in a region that requires it, the server MUST verify `appData.signedAppTransactionInfo` the same way and read its `appTransactionId`. If the notification is for the iOS app but has no `signedAppTransactionInfo`, the server MUST log a warning and respond **HTTP 200**, since Apple would retry any other status for days and a retry cannot add what is missing. It MUST then log out every device whose `app_transaction_id` matches and that was registered no later than the notification's `signedDate`, exactly as `POST /d/logout` does (see API-037). A replayed notification therefore cannot log out a device registered after consent was given again. Apple stops the app from launching, but the Safari extension runs in Safari, so revoking the device is what stops its uploads.

For an accepted notification the server MUST respond **HTTP 200** with

```js
{ "ok": true, "devices": Number } // RESCIND_CONSENT, devices logged out
{ "ok": true }                     // ignored notification
```

### API-057 Digest emails

The server MUST run a digest job every hour. It MUST send each verified watcher whose `email_frequency` is `daily` or `weekly` one digest email that summarizes every user they watch.

A daily digest covers one calendar day in the watcher's `timezone`, from local midnight to the next local midnight (a local day can be 23 or 25 hours long where the clocks change). A weekly digest covers the seven calendar days from a Monday at local midnight to the next Monday at local midnight. The server MUST send a digest during the hour that starts at 06:00 local time on the day after the last day it covers: a daily digest every day, and a weekly digest on Monday. The report a digest links to MUST open on the day it covers, or on the last day of the week, so that a report viewed in the watcher's `timezone` covers the same period as the digest. Where the clocks jump over local midnight, the day starts at the jump.

For each user watched, a digest MUST give the number of screenshots and of high risk alerts in the period it covers, name each of that user's devices that has no logs in the period, and link to that user's report for the period. A digest SHOULD be easy to scan: it SHOULD show those counts as figures, stand out when a count of alerts is above zero, group a device's missing days into one entry, and SHOULD NOT repeat totals when it covers one user. A digest MUST NOT be sent to a watcher whose email is unverified or has a permanent bounce (see API-056).

A failure to build or send one watcher's digest MUST NOT stop the server from sending the others. The server SHOULD log each failure, SHOULD log how many digests were due before it sends any, and SHOULD report the job as failed once it ends if any digest failed.

The server MUST limit how fast it sends digests, so that digests and the other email sent during the job stay under the email provider's sending rate.

### API-067 Email delivery retries

When a send to the email provider fails with any 5xx status, the server SHOULD retry it a few times with backoff before treating the send as failed, whatever the response body is. This includes statuses such as 520 that Cloudflare returns when the connection to the provider fails.

### API-058 `POST /newsletter`

The newsletter list lives in the donations worker's database (`newsletter_signups`), which this server reaches through its `DONATE_DB` binding. Each row is an email with the country (ISO 3166-1 alpha-2) and region (ISO 3166-2 subdivision code, e.g. a US state) that Cloudflare reports for the request that added it, which MAY be absent. Each row also has a random, unguessable `token` that its confirmation and unsubscribe links carry. Newsletters MUST only be sent to rows that are confirmed and not unsubscribed.

The landing site's newsletter form posts here as `application/x-www-form-urlencoded` or `multipart/form-data`, with no authentication.

```
email=user@example.com
cf-turnstile-response=opaque-string
```

The server SHOULD rate limit this endpoint by client IP. It MUST verify `cf-turnstile-response` with Cloudflare Turnstile, as in API-010.

If `email` is a valid address and the token verifies, the server MUST add the lowercased email to the newsletter list, unconfirmed, with the request's location. It MUST then email the address a confirmation link to `{LANDING_URL}/newsletter/confirm?token={token}`, which leads to API-059. It MUST send that email through the `newsletter` SES configuration set, so a complaint about it is handled as a newsletter complaint (API-041). It MUST NOT send another confirmation email to the same address within an hour, and MUST NOT send one to an address that is confirmed and not unsubscribed, or that has a permanent bounce (see API-056). Before emailing an unsubscribed row, the server MUST give it a new `token`, so links in emails sent before it unsubscribed stop working. It MUST NOT change an existing row's confirmed or unsubscribed state. In every one of these cases the server MUST respond **HTTP 303** to `{LANDING_URL}/newsletter/check-email`.

Otherwise the server MUST respond **HTTP 303** to `{LANDING_URL}/newsletter/error` and MUST NOT change the list or send email.

### API-059 `POST /newsletter/confirm`

The landing page at `/newsletter/confirm` posts here as a form with `token=opaque-string`. Confirming takes a `POST` so that a mail scanner fetching the emailed link can't confirm the address.

If `token` matches a row that is not unsubscribed, or one that was sent a confirmation email (API-058) after it unsubscribed, the server MUST mark the row confirmed and not unsubscribed, and MUST respond **HTTP 303** to `{LANDING_URL}/newsletter/subscribed`. Otherwise it MUST respond **HTTP 303** to `{LANDING_URL}/newsletter/error`.

### API-060 `POST /newsletter/unsubscribe?token=[token]`

Every newsletter MUST link to `{LANDING_URL}/newsletter/unsubscribe?token={token}`, a page whose button posts here, and MUST carry the RFC 8058 one-click headers pointing here:

```
List-Unsubscribe: <{server}/newsletter/unsubscribe?token={token}>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

`token` MAY instead be sent as a form field. The server MUST NOT require authentication or a Turnstile token.

If `token` matches a row, the server MUST mark it unsubscribed as of now, even if it already was, so a confirmation email sent before then (API-059) can no longer resubscribe it. A one-click request (a form body of `List-Unsubscribe=One-Click`) MUST then get **HTTP 200**, and any other request **HTTP 303** to `{LANDING_URL}/newsletter/unsubscribed`. If `token` matches no row, the server MUST respond **HTTP 400** to a one-click request, and **HTTP 303** to `{LANDING_URL}/newsletter/error` otherwise.

A `GET` to this URL, from a mail client that opens the `List-Unsubscribe` link in a browser, MUST NOT unsubscribe. The server MUST respond **HTTP 303** to `{LANDING_URL}/newsletter/unsubscribe?token={token}`.

The server MUST NOT unmark an unsubscribed row except through API-059.

### API-042 `POST /bug-report`

The client MAY authenticate with a **Web Token** or a **Device Token**. The client MAY also send no token at all.

The client MUST send a multipart form request:

- `metadata`: JSON
  - ```js
    {
      "message": "Description of the problem",
      "contact_email": "user@example.com" | undefined,
      "platform": "linux" | "windows" | "mac" | "android" | "ios" | "web" | undefined,
      "app_version": "1.2.3" | undefined,
      "platform_details": "Linux 6.8.0-60-lowlatency; Ubuntu 24.04" | undefined,
      "page": "https://app.virtueinitiative.org/partners" | undefined
    }
    ```
- `log_file`: recent client log excerpt (e.g. plain text), undefined if the client has none to offer

The client SHOULD omit `contact_email` when authenticated with a token.

The client SHOULD gather OS/kernel details and send it in `platform_details`.

If the client omits it, the server SHOULD fill it in from the request's `User-Agent` header instead.

A report made from a web page SHOULD send that page's address as `page`, without its query string or fragment, since either can carry a token.

`log_file`, when sent, SHOULD cover roughly the last two days of that client's operational logs.

A client that attaches logs MUST warn the user what will be sent (that up to two days of logs are included) before submitting.

The server SHOULD reject a `log_file` above a reasonable size cap (e.g. 8MB) with **HTTP 400**.

The server SHOULD rate limit this endpoint by client IP address, since it MAY be called without authentication, and MUST respond **HTTP 429** with `{ "code": "too_many_requests" }` once the limit is exceeded.

The server MUST email the report to a fixed internal address and include, the message, `platform`/`app_version`/`platform_details`/`page` if available, and, when authenticated, the reporting user's or device's identity. The report email's subject MUST be a single line.

The server SHOULD set the Reply-To header to the `contact_email` or the email of the authenticated account.

The server SHOULD also send a confirmation email to that same address, when one is known, with its Reply-To header set to the internal address. The confirmation MUST NOT include the report's `message` or any other client-supplied text, since the address MAY be unverified. The server MUST NOT send the confirmation to an account whose email is unverified. A failure to send the confirmation MUST NOT fail the request.

On success, the server MUST respond **HTTP 204**.

## API-051 Admin

Admin routes expose aggregate analytics and read-only database access to a small set of operators. They are hidden: the web app MUST NOT link to them from its navigation.

Admin status MUST come from the `admins` table (one row per admin `user_id`) and MUST NOT be settable through any API route; operators grant it directly in the database. Every route in this group requires a **Web Token**. The server MUST respond **HTTP 403** to any authenticated caller who is not an admin.

The server MUST compute an `AnalyticsMetrics` snapshot once per UTC day on a schedule and store it keyed by that day. The scheduled run MUST happen at the end of the day (23:59 UTC), with every trailing window ending at its scheduled time, and the day key MUST be the UTC day of that scheduled time even if the run starts late. It MUST replace any row already stored for that day, including one stored by a refresh (API-053), so every finished day's row covers the same trailing windows ending at 23:59 UTC.

Metric definitions:

- `users.new_*`: accounts whose `created_at` falls in the trailing window (1, 7, or 30 days).
- `uploading_users.*`: distinct users that own at least one batch uploaded in the trailing window (1, 7, or 30 days).
- `active_users.*`: distinct users in `uploading_users` for the trailing window, plus any user who is an accepted partner watching one of them, each counted once. Pending partnerships MUST NOT count. Activity is defined by device uploads and accepted partnerships only; web sessions MUST NOT be tracked for this purpose because it would add a database write per request.
- `active_devices.*`: distinct devices with at least one batch uploaded in the trailing window. Active devices per uploading user is `active_devices.dN / uploading_users.dN` for the same window, derived by the client (falling back to `active_users.dN` on snapshots stored before `uploading_users` existed).
- `devices.total`: devices that are not soft-deleted. `devices.owners`: distinct users with at least one live device. `devices.by_platform` counts live devices per platform string. `devices.by_version` counts live devices per platform and the `app_version` each last reported (API-036), with a device that has none counted under `"unknown"`; a platform with no live devices MUST be omitted.
- `partners.watched_users`: distinct watched users with at least one accepted partnership.
- Devices per person is `devices.total / devices.owners` and partners per person is `partners.accepted / partners.watched_users`, each over people who have at least one, and 0 when the denominator is 0. Clients compute these from the counts.
- `locked_passwords.total`: entries that are not soft-deleted.
- `newsletter.subscribers`: rows in `newsletter_signups` (`DONATE_DB`, see API-058 to API-060) that are confirmed and not unsubscribed (`confirmed_at IS NOT NULL AND unsubscribed_at IS NULL`).

### API-052 `GET /admin/analytics?days=[days]`

`days` is optional, defaults to 90, and MUST be clamped to at most 365.

The server MUST return the stored snapshots for the most recent `days` days, newest first:

```js
// array of AnalyticsSnapshot
```

### API-053 `POST /admin/analytics/refresh`

The server MUST compute the metrics now, store them as today's snapshot (replacing any existing row for today), and respond **HTTP 200** with the resulting `AnalyticsSnapshot`. That row lasts only until the day's scheduled snapshot (API-051) replaces it.

### API-054 `GET /admin/query/presets`

The server MUST return the list of named queries it can run:

```js
// array of AdminQueryPreset
```

### API-055 `POST /admin/query`

The client MUST send exactly one of:

```js
{ "preset": "signups_by_day", "limit": 100 }
{ "sql": "SELECT email, created_at FROM users ORDER BY created_at DESC", "limit": 100, "allow_scan": false }
```

`limit` is optional, defaults to 100, and MUST be an integer between 1 and 500. `allow_scan` is optional and defaults to false.

The server MUST respond **HTTP 404** for an unknown preset name.

Raw `sql` MUST be a single read-only statement: it MUST begin with `SELECT` or `WITH` (ignoring comments, whitespace and case) and MUST NOT contain more than one statement. The server MUST reject anything else with **HTTP 400** before executing it. The server MUST wrap it so the parser itself guarantees a SELECT and the result is bounded to `limit` rows (a `LIMIT` clause is applied by the server, whatever the query says), and MUST report `truncated: true` when more rows matched. The same bound applies to presets.

The server MUST NOT return credential or secret material from either presets or raw queries. The credential columns are at minimum `password_hash`, `password_salt`, `encrypted_priv_key`, `encrypted_xwing_priv_key`, `wrapped_value`, `access_keys`, and any column whose name ends in `token_hash`. The server MUST drop result columns with those names. Matching is by output column name only, so an alias or expression over a credential column is not hidden; this guards against accidental exposure and is not a security boundary against a determined admin. The server SHOULD render 16-byte BLOB values as UUID strings and other BLOBs as hex.

Rows read are billed, so the server SHOULD inspect the plan of raw `sql` (`EXPLAIN QUERY PLAN`, which reads no table rows) before executing it. If the plan contains a full scan of a large table (at present `batches`) and `allow_scan` is not true, the server MUST NOT execute the query and MUST respond **HTTP 400**:

```js
{
  "code": "query_full_scan",
  "details": { "code": "full_scan", "tables": ["batches"], "plan": ["SCAN batches", ...] }
}
```

Presets are trusted and skip the plan check.

The server MUST respond **HTTP 200** with an `AdminQueryResult`, including `rows_read` as reported by the database so the caller can see what the query cost. A query the database rejects MUST produce **HTTP 400** with `code: "query_failed"` and the database message in `details`.

## API-061 Feature flags

Feature flags turn a feature on for some users before everyone. The server MUST evaluate flags; clients MUST receive only the result, as `feature_flags` on `User` and `DeviceSettings`, and MUST treat a key absent from that list as off.

Each flag has a `key` matching `^[a-z0-9_]{1,64}$` and an integer `rollout_percent` from 0 to 100. At 0 the flag is on only for users with a `true` override; at 100 it is on for everyone without a `false` override.

A user MAY have an override of `true` or `false` per flag key. Overrides MUST be stored on the user's row, MUST NOT be stored in `settings` (which the user can write through API-020), and MUST NOT be settable through any route outside this section. The server MUST ignore an override whose key names no flag.

A flag is enabled for a user as follows:

```
enabled(flag, user) = override(user, flag.key) ?? bucket(flag.key, user.id) < flag.rollout_percent * 100
bucket(key, user_id) = uint32_be(sha256(utf8(key + ":" + user_id))[0..4]) % 10000
```

`user_id` is the lowercase hyphenated UUID string. The bucket MUST depend only on the flag key and the user id, so that a user's result does not change when their email does, and raising `rollout_percent` never turns a flag off for a user who had it. For `DeviceSettings` the user is the device's owner, so that all of a user's devices agree.

Evaluating flags MUST NOT write to the database. The server SHOULD read a user's overrides from the user row it already reads to build the response, and MAY cache the flag table in memory for up to 60 seconds. A change MAY therefore take that long, plus the time until a device next fetches its settings (CORE-005), to reach a client. A server instance that changes a flag SHOULD drop its own cache.

Every route in this section is an admin route: API-051's authentication and **HTTP 403** rules apply. A `:key` that does not match the key format MUST produce **HTTP 400**.

### API-062 `GET /admin/flags`

The server MUST return every flag, ordered by `key`:

```js
// array of FeatureFlag
```

### API-063 `PUT /admin/flags/:key`

The client MUST send:

```js
{
  "rollout_percent": 25,
  "description": "..." | null | undefined
}
```

The server MUST answer a CORS preflight for this route from the web app's origin with `PUT` allowed.

The server MUST create the flag if it does not exist and otherwise update it, leaving `description` unchanged when it is omitted. It MUST respond **HTTP 400** if `rollout_percent` is not an integer from 0 to 100, and otherwise **HTTP 200** with the resulting `FeatureFlag`.

### API-064 `DELETE /admin/flags/:key`

The server MUST delete the flag and remove its key from every user's overrides, so that a later flag with the same key starts with none. It MUST respond **HTTP 404** for an unknown key and otherwise **HTTP 204**.

### API-065 `PUT /admin/flags/:key/users`

The client MUST send:

```js
{
  "email": "user@example.com",
  "enabled": true | false | null
}
```

The server MUST set the override for the user with that email, or remove it when `enabled` is `null`. It MUST respond **HTTP 404** if the flag or the user does not exist, and otherwise **HTTP 200** with the resulting `FeatureFlag`.

### API-066 `GET /dev/emails`

This previews every email template rendered with made-up data, inside a mock email client. Only used in dev. The server MUST serve it only when `EMAIL_DELIVERY_MODE` is `log`, which only a local dev environment sets. Otherwise it MUST respond **HTTP 404**.

The query `t` selects a template by ID, defaulting to the first. With `raw=html` or `raw=text`, the server MUST respond with that template's HTML or plain text body alone. Otherwise it MUST respond with a page that lists the templates and shows the selected one, with its subject, sender and recipient, as HTML or plain text, at desktop or mobile width.

## API-068 Announcements

Announcements tell people using the client apps something they need to know, such as that they must update by hand. The server MUST choose a device's announcement and send it as `announcement` in `DeviceSettings`; clients only display it (CLIENT-033). It therefore reaches a device whenever the device next fetches its settings (CORE-005).

A client SHOULD send its app version, such as `0.1.9`, in an `X-Virtue-Version` header on every request. A valid version is 1 to 32 letters, digits, `.`, `+` or `-`, starting with a digit. Versions MUST compare as dot-separated whole numbers, with a missing part counting as 0, ignoring anything from the first character that is neither a digit nor a dot (so `0.2.0-dev` compares as `0.2.0`). A request with no version, or one that is not valid, MUST count as lower than every version, since only clients older than this header send none.

An announcement applies to a device when its `platforms` is `null` or contains the device's platform, and its `below_version` is `null` or the device's version is lower than it. When several apply, the server MUST send the newest. When none applies, `announcement` MUST be `null`.

Choosing an announcement MUST NOT write to the database. The server MAY cache the announcement table in memory for up to 60 seconds, and a server instance that changes an announcement SHOULD drop its own cache.

Every route in this section is an admin route: API-051's authentication and **HTTP 403** rules apply.

### API-069 `GET /admin/announcements`

The server MUST return every announcement, newest first:

```js
// array of Announcement
```

### API-070 `POST /admin/announcements`

The client MUST send:

```js
{
  "message": "...",
  "url": "https://..." | null | undefined,
  "level": "info" | "warning" | "urgent",
  "platforms": ["windows", ...] | null | undefined,
  "below_version": "0.2.0" | null | undefined
}
```

`message` MUST be 1 to 280 characters after trimming. `url` MUST be an `https` URL. `platforms` MUST NOT be empty, and each MUST be one of `linux`, `macos`, `windows`, `android` or `ios`. `below_version` MUST be one or more whole numbers separated by dots. The server MUST respond **HTTP 400** otherwise, and **HTTP 200** with the created `Announcement`.

### API-071 `DELETE /admin/announcements/:id`

The server MUST delete the announcement, so that no device is sent it from then on. It MUST respond **HTTP 404** for an unknown id and otherwise **HTTP 204**.

### API-074 `PUT /admin/announcements/:id`

The client MUST send the same body as API-070. The server MUST validate it in the same way and respond **HTTP 400** otherwise. It MUST respond **HTTP 404** for an unknown id. Otherwise it MUST update the announcement's message, link, level, platforms and version rule, keeping its `id` and `created_at` unchanged, and respond **HTTP 200** with the updated `Announcement`. As with API-070 and API-071, it MUST clear the server's announcement cache so devices see the change when they next fetch their settings (API-068).

## API-075 Error responses

Every error response MUST be built by the same helper in the API server. This includes request validation failures (API-004), unknown routes, unsupported API versions (API-005) and unexpected errors. Error examples elsewhere in this spec show only the fields particular to their endpoint; the fields below are present on every error response.

An error response MUST carry:

- `code`: a stable `snake_case` string for programs to branch on. A released code MUST keep its name and meaning; a new situation MUST get a new code rather than reuse one.
- `error`: a full sentence for a person, saying what happened and what to do. It MUST be present on every error response and MUST be safe to show as is.

A failed email and password check MUST use `code` `invalid_credentials`.

An error response MAY carry `details` for developers, whose shape is specific to the endpoint. Clients MUST NOT show `details` to a person. The HTTP status of an error response MUST stay the status that endpoint already specifies.

Codes already read by clients MUST keep their names: `invalid_session` (API-003), `device_not_found` (API-036, API-038), `turnstile_failed` (API-010), `email_bounced` (API-010), `link_pending` and `link_expired` (API-035), and `full_scan` inside `details` (API-055). Released clients decide by HTTP status or `code`, not by the text of `error`, except that an `error` string a released client matches on MUST keep its exact value.
