# Accounts and keys

This page follows an account from signup to deletion and shows what happens to its keys at each
step, across the web app, the API and the client apps. Every account has two key pairs, an X25519
one and an X-Wing one (X25519 combined with the post-quantum ML-KEM-768, BATCH-005). An account
from before X-Wing has only the first until its next web login. The private keys reach the server
encrypted with a key derived from the password, and devices are given public keys only. The exact rules are in the specs (each step names its sections), and the
primitives (Argon2id parameters, HKDF labels, HPKE suite) are in the public security page
[`landing/src/content/help/security/index.mdx`](../landing/src/content/help/security/index.mdx).
This page shows how the steps connect and where each one lives in the code.

## The pieces

| Name                       | What it is                                                                       | Where it lives                                           |
| -------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Password salt              | Random bytes chosen at signup, fed to Argon2id with the password                 | Server (`users`), returned by `GET /user/login-material` |
| `password_auth`            | `HKDF("auth", Argon2id(password))`, which the client sends to authenticate       | Sent on login; the server stores its SHA-256             |
| Password wrapping key      | `HKDF("key", Argon2id(password))`, an AES key that encrypts the private keys     | The browser's `localStorage`                             |
| Key pairs                  | An X25519 pair and an X-Wing pair, one of each per account                       | Public keys on the server, in the clear                  |
| `encrypted_priv_key`       | The X25519 private key, encrypted with the password wrapping key                 | Server (`users`)                                         |
| `encrypted_xwing_priv_key` | The X-Wing private key (a 32-byte seed), encrypted the same way                  | Server (`users`)                                         |
| Passkey wrapping key       | `HKDF("passkey-key", PRF output)`, one AES key for each passkey                  | The browser's `localStorage`, with the passkey's ID      |
| Passkey key copies         | Both private keys, encrypted with one passkey's wrapping key                     | Server (`passkeys`), one row for each passkey            |
| Device `wrapping_keys`     | The public keys a device encrypts batch keys for: the owner's and each partner's | Device settings (API-002 `DeviceSettings`)               |
| Batch key                  | A fresh AES-256 key for one batch                                                | Stored wrapped for each reader, in `access_keys`         |
| Web refresh token          | An opaque session token, valid for a year                                        | `refresh_token` cookie                                   |
| Device refresh token       | An opaque token with a 1,000-year lifetime                                       | The device's `event_state.json`                          |

> Note: "wrapping key" means two different things in this repo. In the web app
> (`web/src/utils/api/session.ts`) it is the AES key that comes from the password and encrypts the
> private keys. In the device settings and the Rust core it is the list of public keys a device
> wraps each batch key for. Check which one a piece of code means before you change it.

## Signing up

Signup happens in the web app, which is the one place that needs the private keys. The browser asks
`GET /user/login-material` (API-015) for the current Argon2id parameters, picks a random salt, and
runs `derivePasswordMaterial` (`web/src/utils/api/crypto.ts`) to get both `password_auth` and the
password wrapping key. It generates both key pairs, encrypts the private keys with the wrapping
key, and sends `password_auth`, the salt, the public keys and the encrypted private keys to
`POST /signup` (API-010) with the email and a Turnstile token. The server hashes `password_auth` once more with SHA-256 (`api/src/lib/password.ts`),
stores it with the rest, and signs the browser in.

The account works at once, with its email not yet confirmed (API-077). The server emails a link
that confirms it, and until then sends that address nothing but the link, a password reset or a
partner invite. The web app keeps a banner up, and after a day a dialog too (WEB-077), and the
device apps show a reminder (CLIENT-040). Signup links emailed before version 0.1.12 carry a token
in place of the email, and still work (API-011).

`Session.fromSignup` in `web/src/utils/api/session.ts` does the browser's half. It also
saves the password wrapping key in `localStorage`, so the next page load can decrypt the private
keys again without asking for the password.

## Signing in to the web app

Login runs the same derivation with the account's own salt. The browser asks
`GET /user/login-material?email=…` for the salt (for an unknown email the server makes up a
stable salt, so the response looks the same whether or not the account exists), derives
`password_auth` and the wrapping key, and sends `POST /login` (API-016). Every login also carries
a newly made X-Wing pair, which the server keeps only if the account has none. That is how older
accounts get one, and the release that added it ended the web sessions of accounts without one so
that they would.
The server sets the `refresh_token` cookie. The browser then saves the wrapping key, fetches
`GET /user`, and decrypts the private keys with it. On a later page load `Session.restore` repeats the last two steps
from the saved wrapping key, so the password is typed once per browser. Logging out clears the
saved key and the log cache (WEB-013).

## Passkeys

A passkey can sign in to the web app and open the private keys, alongside a password or instead of
one (API-083). The server only checks the passkey's signature, as any WebAuthn site does. The keys
come from the WebAuthn PRF extension: the browser asks the authenticator for a secret tied to that
passkey and a fixed input (SHA-256 of `"virtue-initiative passkey prf v1"`), and the authenticator
gives the same 32 bytes every time. `HKDF("passkey-key", …)` turns that into an AES key, which
encrypts a copy of both private keys for that passkey alone. The PRF output never leaves the
browser, so the server holds nothing that opens those copies.

So each passkey works like another password with its own copy of the keys: adding one
(`POST /passkey`, API-085) needs the keys open in this browser, and removing one deletes only its
copy. An account made with a passkey has no password, `password_hash` is empty and
`users.encrypted_priv_key` is null, until the owner adds one in Settings after a passkey check
(API-050). The server refuses to remove the last way in (API-087). The browser keeps the passkey's
wrapping key and credential ID, so a reload opens the right copy (WEB-004). Removing the passkey
this browser used logs it out (WEB-078). A password reset deletes every passkey with the keys they
wrapped (API-014). A password change leaves passkeys working, so the email about it names them, and
adding a passkey emails the owner too (API-050, API-085).

Passkeys sign in to the web app only. The apps sign in through the browser with a device link, so
they never need the PRF.

## Signing in on a device

A device never asks for the password. It signs in with a **device link** (API-079):

1. The app asks `POST /d/link` (API-080) for a link. It gets a secret `device_code`, a short
   `user_code` such as `WDJB-MJHT`, and the web app addresses to open.
2. The app opens one in a browser, to sign in or to create an account. The page (WEB-076) shows
   which device is asking, and the user approves it (API-082). A signup that came from the device
   approves it without asking. The user can also type the code into a browser on another device.
3. Meanwhile the app sends its `device_code` to `POST /d/device` (API-035, CORE-036) every few
   seconds. Once the link is approved, the server returns a device refresh token and the device
   settings. If that reply is lost, asking again gets the same device until the link expires.

Apps from before version 0.1.12 send the email and a `password_auth` derived in Rust instead
(`derive_password_auth` in `client/core/src/crypto.rs`, contract 2 in
[`contracts.md`](contracts.md)), which the server still accepts. Devices only ever encrypt, so
the public keys in `wrapping_keys` are all they get. The password wrapping key and the private
keys stay in the browser. Each entry carries the reader's X25519 key, and their X-Wing key when
they have one, and the device wraps each batch key for X-Wing where there is one and for X25519
otherwise (BATCH-005). Client apps from before X-Wing wrap for X25519 only.

A sign-in registers a new device, unless the install sends the id of a device the account
already owns, which the server then restores (API-035, CORE-035, decision
[0005](decisions/0005-sign-back-in-as-the-same-device.md)). Signing out with
`POST /d/logout` (API-037) revokes the token, deactivates the device and emails the owner and
their partners.

## Adding and removing partners

`POST /partner` (API-023) emails an invite link. The invited person opens it, the web app checks
it with `POST /partner/validate` (API-024), and once they are signed in (or have signed up)
`POST /partner/accept` (API-025) marks the partnership `accepted`. The partner's public keys have
been on the server since their own signup or login, so accepting changes which keys the owner's devices are
given and nothing else.

The API builds `wrapping_keys` from the owner's public keys plus those of every accepted
partner (`listBatchAccessRecipientsForOwner` in `api/src/lib/db.ts`), and every `GET /d/device`
and `POST /d/batch` response carries fresh settings. A new partner can therefore read batches from
the upload after the device next hears from the server (usually one batch later). Batches uploaded
before then were wrapped for the old set of readers. Removing a partner with
`DELETE /partner/:id` (API-027) works the same way in reverse: later batches leave them out, and
`GET /data` (API-033) stops listing the owner's batches for them at once, although older batches
still hold a key wrapped for them.

## Changing a password and resetting it

A password change keeps the key pairs, and a reset replaces them. That decides whether the owner can
still read their old logs.

A change is `POST /user/password` (API-050). The browser decrypts the private keys with the
current password, encrypts the same keys under a key derived from the new password, and sends them
with a new salt and `password_auth`. The public keys stay the same, so every batch stays
readable. The server
signs out the user's other web sessions and leaves device sessions alone, since a device token has
no tie to the password.

A reset runs from `POST /password-reset` to `POST /password-reset/finalize` (API-012 to API-014).
The old private keys can only be decrypted with the old password, so the browser generates new
key pairs and the server replaces the old ones, and deletes every passkey, whose copies hold the
old keys. The owner loses access to every batch wrapped for
the old public keys, which is why the web app warns before a reset and points anyone who still knows
their password to Settings (WEB-032). Each batch key is wrapped separately for every reader, so the
partners' copies are unaffected, and partners can still read everything uploaded before the reset.

## Deleting things

Deleting a device from the web app (`DELETE /device/:id`, API-031) deletes it, its batch rows
and their encrypted files in R2, and emails the owner and their partners. Deleting an account
(`DELETE /user`, API-021) removes the account, its devices, batches, sessions and tokens, but
leaves the batch files in R2 to expire under the bucket's 30-day rule (see
[`api/architecture.md`](../api/architecture.md)). With the database rows gone, nothing points at
them in the meantime.

## Where the code is

| Step                         | Web                                                       | API                                                      | Rust core                        |
| ---------------------------- | --------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| Deriving keys from passwords | `derivePasswordMaterial` in `web/src/utils/api/crypto.ts` | `api/src/lib/password.ts`                                | `derive_password_auth`           |
| Passkeys                     | `web/src/utils/passkey.ts`, `derivePasskeyWrappingKey`    | `api/src/lib/passkeys.ts`, `api/src/routes/passkeys.ts`  |                                  |
| Sessions and saved keys      | `web/src/utils/api/session.ts`                            | `api/src/routes/auth.ts`, `api/src/middleware/auth.ts`   | `client/core/src/module/auth.rs` |
| Device settings              |                                                           | `buildDeviceSettings` in `api/src/routes/device-only.ts` | `client/core/src/api.rs`         |
| Partners                     | `web/src/pages/Partners/`                                 | `api/src/routes/partners.ts`                             |                                  |
| Wrapping and unwrapping      | `unwrapBatchKey` in `web/src/utils/api/crypto.ts`         |                                                          | `client/core/src/crypto.rs`      |

This page covers the main paths. Each step has more to it (rate limits, bounced emails, Turnstile,
withdrawn invites), and the specs cover those. Where this page and a spec disagree, the spec is
right and this page needs fixing.
