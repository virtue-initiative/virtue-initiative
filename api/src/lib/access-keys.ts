import { decode, encode } from '@msgpack/msgpack';
import { decodeBase64, encodeBase64 } from './encoding';
import { bytesToUuid, uuidToBytes } from './db';

// batches.access_keys holds one HPKE-wrapped batch key per recipient. It is
// stored as msgpack([[user id (16 bytes), wrapped key], ...]), which is about a
// third smaller than the `{ "<uuid>": "<base64>" }` JSON the device uploads.

export function encodeAccessKeys(accessKeys: Record<string, string>): Uint8Array {
  return encode(
    Object.entries(accessKeys).map(([userId, wrappedKey]) => [
      new Uint8Array(uuidToBytes(userId)),
      new Uint8Array(decodeBase64(wrappedKey)),
    ]),
  );
}

/**
 * Returns the base64 wrapped key stored for `userId`, or null if there is none. A
 * stored value that can't be decoded also gives null, so the batch is left out, but it
 * is logged with `batchId`: it means a corrupt row, not a batch the user can't read.
 */
export function wrappedKeyForUser(stored: string, userId: string, batchId: string): string | null {
  try {
    // Rows written before the column became msgpack hold the uploaded JSON as
    // text. They age out with the 30-day batch retention.
    if (stored.startsWith('{')) {
      return (JSON.parse(stored) as Record<string, string>)[userId] ?? null;
    }

    // Otherwise the msgpack, in the hex that listBatches reads it as.
    const bytes = Buffer.from(stored, 'hex');
    for (const [id, wrappedKey] of decode(bytes) as Array<[Uint8Array, Uint8Array]>) {
      if (bytesToUuid(id) === userId) {
        return encodeBase64(wrappedKey) ?? null;
      }
    }
    return null;
  } catch (err) {
    console.warn(`[access-keys] could not decode access_keys of batch ${batchId}`, err);
    return null;
  }
}
