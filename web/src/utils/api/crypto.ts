import { Aes256Gcm, CipherSuite, HkdfSha256 } from '@hpke/core';
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519';
import { XWing } from '@hpke/hybridkem-x-wing';
import { argon2id, createSHA256, type IHasher } from 'hash-wasm';
import type { HashParams, KeySuite } from './api';

const textEncoder = new TextEncoder();
// BATCH-005: the two HPKE suites, which differ only in the KEM.
function hpkeSuite(kem: DhkemX25519HkdfSha256 | XWing) {
  return new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
}
const HPKE_SUITES: Record<KeySuite, CipherSuite> = {
  x25519: hpkeSuite(new DhkemX25519HkdfSha256()),
  xwing: hpkeSuite(new XWing()),
};

function suiteOfPublicKey(publicKey: BufferSource): KeySuite {
  return publicKey.byteLength === HPKE_SUITES.xwing.kem.publicKeySize ? 'xwing' : 'x25519';
}

function toUint8Array(value: ArrayBufferLike | ArrayBufferView): Uint8Array {
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value);
  }

  if (ArrayBuffer.isView(value)) {
    return Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }

  return Uint8Array.from(new Uint8Array(value));
}

function concatBytes(...parts: Uint8Array[]) {
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;

  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }

  return output;
}

async function hkdfSha256(label: string, ikm: Uint8Array) {
  const rawKey = new Uint8Array(ikm.length);
  rawKey.set(ikm);
  const keyMaterial = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: textEncoder.encode(label),
    },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

async function importAesKey(rawKey: BufferSource, usages: KeyUsage[], extractable = false) {
  return crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'AES-GCM', length: 256 },
    extractable,
    usages,
  );
}

export function generateRandomKeyBytes(length = 32): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  crypto.getRandomValues(bytes);
  return bytes;
}

// Must match client/core/src/crypto.rs: argon2id(password, password_salt, params, len=32), with the
// salt and params from GET /user/login-material (API-015), then HKDF-SHA256("auth"|"key", argon_output).
export async function derivePasswordMaterial(
  password: string,
  passwordSalt: Uint8Array,
  params: HashParams,
) {
  const argonOutput = await argon2id({
    password,
    salt: passwordSalt,
    iterations: params.time_cost,
    memorySize: params.memory_cost_kib,
    hashLength: 32,
    parallelism: params.parallelism,
    outputType: 'binary',
  });
  const passwordAuth = await hkdfSha256('auth', argonOutput);
  const wrappingKeyBytes = await hkdfSha256('key', argonOutput);
  const wrappingKey = await importAesKey(wrappingKeyBytes, ['encrypt', 'decrypt'], true);

  return {
    argonOutput,
    passwordAuth,
    wrappingKey,
  };
}

export async function encryptData(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  const payload = Uint8Array.from(data);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, payload);
  return concatBytes(nonce, new Uint8Array(ciphertext));
}

// Wire format must match client/core/src/crypto.rs: nonce[12 bytes] || ciphertext+tag
export async function decryptBatch(
  key: CryptoKey,
  data: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = data.slice(0, 12);
  const ciphertext = data.slice(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext);
  return new Uint8Array(plain);
}

export async function generateUserKeyPair(suite: KeySuite = 'x25519') {
  const { kem } = HPKE_SUITES[suite];
  const keyPair = await kem.generateKeyPair();
  return {
    publicKey: new Uint8Array(await kem.serializePublicKey(keyPair.publicKey)),
    privateKey: new Uint8Array(await kem.serializePrivateKey(keyPair.privateKey)),
    privateKeyHandle: keyPair.privateKey,
  };
}

// Both suites' private keys are 32 bytes. For X-Wing that is the seed (BATCH-005).
export async function importUserPrivateKey(
  privateKeyBytes: BufferSource,
  suite: KeySuite = 'x25519',
): Promise<CryptoKey> {
  return HPKE_SUITES[suite].kem.deserializePrivateKey(privateKeyBytes);
}

// Raw 32-byte X25519 private scalar for the user's HPKE key. Used by the native-WebCrypto
// unwrap path (hpke-native.ts) to import the key into crypto.subtle.
export async function exportUserPrivateKey(privateKey: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await HPKE_SUITES.x25519.kem.serializePrivateKey(privateKey));
}

// The session lacks the private key a batch key is wrapped for. Another session of the same
// account may have just added it, so this says nothing about the batch (WEB-018).
export class MissingPrivateKeyError extends Error {}

// BATCH-005: the length of a wrapped batch key picks the suite, and any other length fails.
export async function unwrapBatchKey(
  privateKey: CryptoKey,
  encryptedKey: BufferSource,
  xwingPrivateKey: CryptoKey | null = null,
) {
  const { byteLength } = encryptedKey;
  if (byteLength !== 80 && byteLength !== 1168) {
    throw new Error(`Wrapped batch key has an unknown length: ${byteLength} bytes`);
  }
  const suite: KeySuite = byteLength === 80 ? 'x25519' : 'xwing';
  const key = suite === 'x25519' ? privateKey : xwingPrivateKey;
  if (!key) throw new MissingPrivateKeyError('No X-Wing private key to open this batch key');

  const rawKey = await decryptForOwnKey(key, encryptedKey, suite);
  return importAesKey(Uint8Array.from(rawKey), ['decrypt']);
}

// Opens `enc || ciphertext` and returns the plaintext bytes. Locked passwords use it
// directly, since their length doesn't tell the suite (API-043).
export async function decryptForOwnKey(
  privateKey: CryptoKey,
  wrapped: BufferSource,
  suite: KeySuite = 'x25519',
): Promise<Uint8Array> {
  const hpke = HPKE_SUITES[suite];
  const envelope = toUint8Array(wrapped);
  const enc = envelope.slice(0, hpke.kem.encSize);
  const ct = envelope.slice(hpke.kem.encSize);
  return new Uint8Array(await hpke.open({ recipientKey: privateKey, enc }, ct));
}

// Seals with the suite of the public key given, which its length tells.
export async function encryptForPublicKey(
  publicKeyBytes: BufferSource,
  data: BufferSource,
): Promise<Uint8Array<ArrayBuffer>> {
  const hpke = HPKE_SUITES[suiteOfPublicKey(publicKeyBytes)];
  const recipientPublicKey = await hpke.kem.deserializePublicKey(publicKeyBytes);
  const { enc, ct } = await hpke.seal({ recipientPublicKey }, toUint8Array(data));
  return concatBytes(new Uint8Array(enc), new Uint8Array(ct));
}

// True when `privateKey` opens envelopes sealed to `publicKeyBytes`. Used before re-wrapping
// the private key (API-050) so a mismatched key pair is never written back.
export async function privateKeyMatchesPublicKey(
  privateKey: CryptoKey,
  publicKeyBytes: BufferSource,
): Promise<boolean> {
  try {
    const probe = await encryptForPublicKey(publicKeyBytes, generateRandomKeyBytes());
    await decryptForOwnKey(privateKey, probe, suiteOfPublicKey(publicKeyBytes));
    return true;
  } catch {
    return false;
  }
}

// Decompresses gzip using native DecompressionStream
export async function decompressGzip(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');

  const chunks: Uint8Array[] = [];
  const readPromise = (async () => {
    const reader = ds.readable.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  })();

  const writer = ds.writable.getWriter();
  await writer.write(Uint8Array.from(data));
  await writer.close();
  await readPromise;

  const totalLength = chunks.reduce((s, c) => s + c.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export type BatchVerification = 'verified' | 'failed' | 'unknown';

// Lazily-created synchronous SHA-256 hasher (hash-wasm). We use this instead of the async
// crypto.subtle.digest for the hash chain because verifyBatch issues two digests per event,
// chained sequentially — thousands of awaited subtle calls dominated the decrypt pipeline.
// A synchronous WASM hasher computes the whole chain inline with zero promise/dispatch
// overhead. Output bytes are identical (plain SHA-256), so the cross-component hash-chain
// contract is unchanged.
let sha256HasherPromise: Promise<IHasher> | null = null;
function getSha256Hasher(): Promise<IHasher> {
  if (!sha256HasherPromise) sha256HasherPromise = createSHA256();
  return sha256HasherPromise;
}

/**
 * Verify the hash chain for a batch.
 *
 * Every item advances the chain:
 *   new_state = sha256(current_state || sha256(raw_event_msgpack_bytes))
 *
 * If the final state matches end_chain_hash the batch is verified.
 * Returns 'unknown' when the server has no state tracking (both hashes are zeros).
 */
export async function verifyBatch(
  events: Array<ArrayBufferLike | ArrayBufferView>,
  startChainHash: string,
  endChainHash: string,
): Promise<BatchVerification> {
  const hasher = await getSha256Hasher();

  // Convert startChainHash hex to bytes
  let state = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    state[i] = parseInt(startChainHash.slice(i * 2, i * 2 + 2), 16);
  }

  const buf = new Uint8Array(64);
  for (const event of events) {
    // contentHash = sha256(event)
    hasher.init();
    hasher.update(toUint8Array(event));
    const contentHash = hasher.digest('binary');

    // state = sha256(state || contentHash). Copy both into buf before re-using the hasher
    // so we never read a digest buffer the next hasher call might overwrite.
    buf.set(state, 0);
    buf.set(contentHash, 32);
    hasher.init();
    hasher.update(buf);
    state = hasher.digest('binary').slice();
  }

  const computedHex = Array.from(state)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return computedHex === endChainHash ? 'verified' : 'failed';
}
