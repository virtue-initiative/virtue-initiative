import type { DataLog } from '../../utils/api/api';

export type FeedLog = DataLog & {
  image_w?: number;
  image_h?: number;
};

export function toUint8Array(value: unknown): Uint8Array | undefined {
  if (!value) return undefined;
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  return undefined;
}
