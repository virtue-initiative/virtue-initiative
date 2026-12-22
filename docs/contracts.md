# Cross-component contracts

The Rust core (`client/core/`) writes batches and the web app (`web/`) reads them, with separate
implementations of the same formats in two languages. Both sides have to agree on three things to
the bit. This page lists those three, the files on each side, and how we keep them in step. If you
change one side, you **must** change the other to match in the same change.

The shared test vectors in `batch-format/vectors/` (BATCH-008) pin all three. Both sides' tests
check them, so drift on either side fails CI. If you change a contract on purpose, regenerate the
vectors too, and expect both test suites to need the new ones.

## 1. Batch wire format

Rust produces batches and TypeScript consumes them.
[`batch-format/SPEC.md`](../batch-format/SPEC.md) is the source of truth:

```
event → msgpack({ts, risk?, type, data?})
events → msgpack([event, ...]) → gzip → AES-256-GCM(batchKey)
wire:  nonce[12 bytes] || ciphertext+tag
```

- Rust: `client/core/src/module/upload/batch.rs`, `client/core/src/crypto.rs`
- TypeScript: `web/src/utils/api/batch-materializer.ts`, `web/src/utils/api/crypto.ts`

## 2. Password auth derivation

Login must hash the password the same way on both platforms before sending it. The salt and the
Argon2id parameters come from `GET /user/login-material` (API-015):

```
argon2id(password, salt=password_salt, m/t/p=params, len=32)
then HKDF-SHA256("auth", argon_output) → Base64 string sent as password_auth
```

The web app also derives `HKDF-SHA256("key", argon_output)` to encrypt the user's private keys.
That one is web-only (see [`accounts-and-keys.md`](accounts-and-keys.md)).

- Rust: `derive_password_auth` in `client/core/src/crypto.rs`
- TypeScript: `derivePasswordMaterial` in `web/src/utils/api/crypto.ts`

## 3. HPKE key wrapping

Each batch key is wrapped once for each reader using HPKE with `HkdfSha256 / Aes256Gcm` and one of
two KEMs, `DhkemX25519HkdfSha256` or X-Wing (BATCH-005). Wire format: `enc[kem.encSize bytes] ||
ciphertext`, and a reader tells the two apart by length.

- Rust: `client/core/src/crypto.rs`
- TypeScript: `unwrapBatchKey` and `encryptForPublicKey` in `web/src/utils/api/crypto.ts`

Rust seals in both suites and never opens, so its tests open what it sealed, and the X-Wing
vectors (`hpke-xwing.json` and `xwing-draft11.json`), with the `hpke` library. The web app seals and
opens both. Its tests run `hpke-xwing.json` through the web app's own functions, and the draft's
vectors through `@hpke/hybridkem-x-wing`. An X-Wing private key is the raw 32-byte seed. The two
libraries' `deriveKeyPair` functions make different keys from the same input, so don't use them to
move a key between the two.

## Retired contracts

Versions before 0.1.11 also agreed on a per-event content hash and a rolling hash state, which the
hash server and the web app used to check a batch (BATCH-006, retired). Nothing reads them now,
so there is no contract to keep. The encoded event bytes are still what BATCH-003 and BATCH-004
describe, and the vectors still pin them.

## Shared JSON shapes

The `access_keys` JSON envelope and the `DeviceSettings` shape are also shared between Rust and the
API. They are plain JSON, so a mismatch shows up as a parse error that tests catch quickly, and
they are left off the list above for that reason. `api/SPEC.md` gives their shapes.

## What not to change without a review across components

- The AES-GCM nonce position or length (it must be the first 12 bytes)
- The msgpack schema (an array at the outer level, each event encoded separately)
- The Argon2id parameters or the HKDF labels (`"auth"`, `"key"`)
- The passkey PRF input (SHA-256 of `"virtue-initiative passkey prf v1"`) or its HKDF label
  (`"passkey-key"`), both in API-083 and `web/src/utils/api/crypto.ts`

Changing any of these breaks every batch already uploaded, every client already installed, or
both. (A changed PRF input or passkey label locks every passkey out of the keys it wraps, since the
authenticator gives a different secret for a different input.) (The Argon2id parameters are the gentlest case, since `GET /user/login-material` hands them
out, but a change still has to keep working for every account created under the old ones.)
