// BATCH-005: whether a batch key can be sealed to a public key. A key of the right length can
// still be one that every sender refuses, and a device would then have nobody to send it to.

const X25519_PRIME = 2n ** 255n - 19n;

// The points of small order (RFC 7748, section 6.1). A shared secret with any of them is all
// zeros, which HPKE requires a sender to refuse (RFC 9180, section 7.1.4).
const X25519_LOW_ORDER = new Set([
  0n,
  1n,
  X25519_PRIME - 1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n,
]);

const ML_KEM_768_COEFFICIENT_BYTES = 1152;
const ML_KEM_768_PUBLIC_KEY_BYTES = 1184;
const ML_KEM_Q = 3329;

function littleEndian(bytes: Uint8Array) {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/** Whether 32 bytes are an X25519 public key that gives a usable shared secret. */
export function isUsableX25519PublicKey(key: Uint8Array) {
  // X25519 ignores the top bit and reduces the rest, so other encodings of the same point count.
  const u = BigInt.asUintN(255, littleEndian(key)) % X25519_PRIME;
  return !X25519_LOW_ORDER.has(u);
}

/**
 * Whether 1,216 bytes are an X-Wing public key: an ML-KEM-768 key, then an X25519 one. X-Wing itself
 * allows a small-order X25519 part, but no honest key has one and it would add no protection.
 */
export function isUsableXWingPublicKey(key: Uint8Array) {
  // FIPS 203, section 7.2: every 12-bit coefficient must be below q.
  for (let i = 0; i < ML_KEM_768_COEFFICIENT_BYTES; i += 3) {
    const first = key[i]! | ((key[i + 1]! & 0x0f) << 8);
    const second = (key[i + 1]! >> 4) | (key[i + 2]! << 4);
    if (first >= ML_KEM_Q || second >= ML_KEM_Q) return false;
  }
  return isUsableX25519PublicKey(key.subarray(ML_KEM_768_PUBLIC_KEY_BYTES));
}
