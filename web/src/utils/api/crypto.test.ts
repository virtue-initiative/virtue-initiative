import { describe, expect, it } from 'vitest';
import {
  decryptBatch,
  decompressGzip,
  encryptData,
  encryptForPublicKey,
  generateUserKeyPair,
  importUserPrivateKey,
  privateKeyMatchesPublicKey,
  unwrapBatchKey,
} from './crypto';

async function makeAesKey(usage: 'encrypt' | 'decrypt' | 'both' = 'both') {
  const usages: KeyUsage[] = usage === 'both' ? ['encrypt', 'decrypt'] : [usage];
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, usages);
}

describe('encryptData / decryptBatch (BATCH-002, WEB-016)', () => {
  it('round-trips arbitrary bytes', async () => {
    const key = await makeAesKey();
    const original = new Uint8Array([1, 2, 3, 4, 5, 100, 200, 255]);
    const encrypted = await encryptData(key, original);
    const decrypted = await decryptBatch(key, encrypted);
    expect(Array.from(decrypted)).toEqual(Array.from(original));
  });

  it('encrypted output starts with 12-byte nonce', async () => {
    const key = await makeAesKey();
    const data = new Uint8Array(16).fill(0xab);
    const encrypted = await encryptData(key, data);
    // nonce (12) + ciphertext + tag (16) = at least 28 bytes + data length
    expect(encrypted.byteLength).toBeGreaterThan(12 + data.length);
  });

  it('each encryption produces different ciphertext (random nonce)', async () => {
    const key = await makeAesKey();
    const data = new Uint8Array(8).fill(0x42);
    const enc1 = await encryptData(key, data);
    const enc2 = await encryptData(key, data);
    expect(Array.from(enc1)).not.toEqual(Array.from(enc2));
  });

  it('decryption fails with wrong key', async () => {
    const key1 = await makeAesKey();
    const key2 = await makeAesKey();
    const data = new Uint8Array([10, 20, 30]);
    const encrypted = await encryptData(key1, data);
    await expect(decryptBatch(key2, encrypted)).rejects.toThrow();
  });
});

describe('generateUserKeyPair / encryptForPublicKey / unwrapBatchKey (BATCH-005, WEB-016)', () => {
  it('wraps and unwraps a batch key round-trip', async () => {
    const { publicKey, privateKeyHandle } = await generateUserKeyPair();

    // Create an AES key to wrap
    const batchKey = await makeAesKey('decrypt');
    const batchKeyRaw = await crypto.subtle.exportKey('raw', batchKey);

    // Encrypt the raw key material for the public key
    const wrapped = await encryptForPublicKey(publicKey, batchKeyRaw);

    // Unwrap using private key
    const unwrapped = await unwrapBatchKey(privateKeyHandle, wrapped);

    // Verify the unwrapped key works for decryption
    const testData = new Uint8Array([1, 2, 3]);
    const encKey = await crypto.subtle.importKey(
      'raw',
      batchKeyRaw,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const encrypted = await encryptData(encKey, testData);
    const decrypted = await decryptBatch(unwrapped, encrypted);
    expect(Array.from(decrypted)).toEqual(Array.from(testData));
  });
});

describe('privateKeyMatchesPublicKey (WEB-061)', () => {
  it('accepts a private key with its own public key and rejects another key pair', async () => {
    const mine = await generateUserKeyPair();
    const other = await generateUserKeyPair();
    const privateKey = await importUserPrivateKey(mine.privateKey);

    expect(await privateKeyMatchesPublicKey(privateKey, mine.publicKey)).toBe(true);
    expect(await privateKeyMatchesPublicKey(privateKey, other.publicKey)).toBe(false);
  });
});

describe('decompressGzip (BATCH-002, WEB-016)', () => {
  it('decompresses gzip-compressed data', async () => {
    const original = new TextEncoder().encode('hello, world!');

    // Compress using CompressionStream
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    await writer.write(original);
    await writer.close();
    const chunks: Uint8Array[] = [];
    const reader = cs.readable.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const compressed = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      compressed.set(chunk, offset);
      offset += chunk.length;
    }

    const decompressed = await decompressGzip(compressed);
    expect(new TextDecoder().decode(decompressed)).toBe('hello, world!');
  });
});
