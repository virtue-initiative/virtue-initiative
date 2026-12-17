import { Env } from '../types/bindings';

/**
 * Put an object directly via the native R2 Workers binding
 */
export async function putObject(
  env: Env,
  key: string,
  body: ReadableStream | ArrayBuffer | string,
  contentType: string,
): Promise<void> {
  await env.BUCKET.put(key, body, {
    httpMetadata: {
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
    },
  });
}

export async function deleteObject(env: Env, key: string): Promise<void> {
  await env.BUCKET.delete(key);
}
