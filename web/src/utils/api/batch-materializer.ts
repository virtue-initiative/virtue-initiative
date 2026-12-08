import { decode } from '@msgpack/msgpack';
import type { Batch } from './api';
import { decryptBatch, decompressGzip, MissingPrivateKeyError, verifyBatch } from './crypto';
import { FeedLog, toUint8Array } from '../../pages/Logs/types';
import { decodeWebpDimensions } from '../webp-dimensions';

// Thrown when crypto/decompression/decoding fails — a permanent failure indicating the batch
// can never be decrypted with the current key (e.g. key rotation). Distinct from network
// errors (plain Error), which are transient and should be retried.
export class DecryptionError extends Error {}

const BATCH_FETCH_TIMEOUT_MS = 20_000;

// Batch payload format must match client/core/src/module/upload/batch.rs:
//   msgpack([msgpack(event), ...]) → gzip → AES-256-GCM (nonce[12] || ciphertext+tag)
export async function decryptAndFlattenBatch(
  batch: Batch,
  openBatchKey: (encryptedKey: string) => Promise<CryptoKey>,
  startChainHash: string,
): Promise<FeedLog[]> {
  // Bounded so one stalled blob can't keep a sync from ever finishing. The cache worker
  // counts a timeout as a transient failure and retries the batch on the next sync.
  const response = await fetch(batch.url, { signal: AbortSignal.timeout(BATCH_FETCH_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Fetch failed (${response.status}) for ${batch.url}`);
  }
  const raw = new Uint8Array(await response.arrayBuffer());
  if (raw.length < 13) {
    throw new DecryptionError(`Batch blob too short for AES-GCM payload: ${batch.url}`);
  }

  let eventBytes: unknown[];
  let batch_status: FeedLog['batch_status'];
  try {
    const batchKey = await openBatchKey(batch.encrypted_key);
    const decrypted = await decryptBatch(batchKey, raw);
    const decompressed = await decompressGzip(decrypted);
    const decoded = decode(decompressed) as unknown;
    eventBytes = Array.isArray(decoded) ? decoded : [];
    const rawEventBytes = eventBytes.map((e) => toUint8Array(e) ?? new Uint8Array());
    batch_status = await verifyBatch(rawEventBytes, startChainHash, batch.end_hash);
  } catch (err) {
    if (err instanceof DecryptionError || err instanceof MissingPrivateKeyError) throw err;
    throw new DecryptionError(`${(err as Error).message}`);
  }

  return eventBytes.map((encodedEvent, index) => {
    const rawEvent = toUint8Array(encodedEvent);
    if (!rawEvent) {
      throw new Error(`Batch event ${index} is not a byte array`);
    }

    const event = decode(rawEvent) as Record<string, unknown>;
    const data =
      event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : {};

    if (Array.isArray(data.image)) {
      data.image = new Uint8Array(data.image as number[]);
    }

    let image_w: number | undefined;
    let image_h: number | undefined;
    if (data.image instanceof Uint8Array) {
      const dims = decodeWebpDimensions(data.image);
      if (dims) {
        image_w = dims.width;
        image_h = dims.height;
      }
    }

    return {
      id: typeof event.id === 'string' ? event.id : `${batch.id}:${index}`,
      device_id: batch.device_id,
      ts: typeof event.ts === 'number' ? event.ts : batch.end_time,
      type: typeof event.type === 'string' ? event.type : 'unknown',
      data,
      created_at: batch.created_at,
      risk: typeof event.risk === 'number' ? event.risk : undefined,
      batch_status,
      source: 'batch' as const,
      image_w,
      image_h,
    };
  });
}
