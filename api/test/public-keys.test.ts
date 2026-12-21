import { describe, expect, it } from 'vitest';
import { isUsableX25519PublicKey, isUsableXWingPublicKey } from '../src/lib/public-keys';
import vectors from '../../batch-format/vectors/xwing-draft11.json';

const PUBLIC_KEYS = vectors.cases.map((c) => new Uint8Array(Buffer.from(c.public_key_hex, 'hex')));

const P = 2n ** 255n - 19n;

function bytesOf(value: bigint) {
  return Uint8Array.from({ length: 32 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
}

/** What a sender sees: WebCrypto refuses a key whose shared secret is all zeros. */
async function givesSharedSecret(key: Uint8Array<ArrayBuffer>) {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const peer = await crypto.subtle.importKey('raw', key, { name: 'X25519' }, false, []);
  try {
    const bits = await crypto.subtle.deriveBits(
      { name: 'X25519', public: peer } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      pair.privateKey,
      256,
    );
    return new Uint8Array(bits).some((byte) => byte !== 0);
  } catch {
    return false;
  }
}

describe('Public keys a device can seal to (API-010, BATCH-005)', () => {
  it('refuses every encoding of a small-order X25519 point, as a sender does (API-010)', async () => {
    const order8 = [
      325606250916557431795983626356110631294008115727848805560023387167927233504n,
      39382357235489614581723060781553021112529911719440698176882885853963445705823n,
    ];
    const canonical = [0n, 1n, P - 1n, ...order8, P, P + 1n];
    for (const u of [...canonical, ...canonical.map((value) => value + 2n ** 255n)]) {
      expect(isUsableX25519PublicKey(bytesOf(u))).toBe(false);
      expect(await givesSharedSecret(bytesOf(u))).toBe(false);
    }
  });

  it('accepts ordinary X25519 keys (API-010)', async () => {
    for (const u of [9n, 2n, P - 2n]) {
      expect(isUsableX25519PublicKey(bytesOf(u))).toBe(true);
      expect(await givesSharedSecret(bytesOf(u))).toBe(true);
    }
  });

  it("accepts the X-Wing draft's own public keys, and refuses one coefficient at q (API-010)", () => {
    expect(PUBLIC_KEYS.length).toBeGreaterThan(0);
    for (const key of PUBLIC_KEYS) {
      expect(key).toHaveLength(1216);
      expect(isUsableXWingPublicKey(key)).toBe(true);

      // 3329 is 0xd01: as the first, then the second, of the last pair of coefficients.
      const first = key.slice();
      first[1149] = 0x01;
      first[1150] = (first[1150]! & 0xf0) | 0x0d;
      expect(isUsableXWingPublicKey(first)).toBe(false);
      const second = key.slice();
      second[1150] = (second[1150]! & 0x0f) | 0x10;
      second[1151] = 0xd0;
      expect(isUsableXWingPublicKey(second)).toBe(false);

      const smallOrder = key.slice();
      smallOrder.fill(0, 1184);
      expect(isUsableXWingPublicKey(smallOrder)).toBe(false);
    }
  });
});
