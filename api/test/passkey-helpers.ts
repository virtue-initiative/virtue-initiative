import { env, SELF } from 'cloudflare:test';
import { BASE, TEST_TURNSTILE_TOKEN, publicKeyFor, xwingPublicKeyFor } from './helpers';

// A software passkey for tests: an ECDSA P-256 key pair that answers WebAuthn challenges the
// way a platform authenticator does, with "none" attestation (API-083). It reports no PRF
// output; the server never sees PRF anyway.

type CborValue = number | string | Uint8Array | CborValue[] | Map<CborValue, CborValue>;

function cborHead(major: number, value: number): number[] {
  if (value < 24) return [(major << 5) | value];
  if (value < 0x100) return [(major << 5) | 24, value];
  if (value < 0x10000) return [(major << 5) | 25, value >> 8, value & 0xff];
  return [
    (major << 5) | 26,
    (value >>> 24) & 0xff,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ];
}

function cbor(value: CborValue): number[] {
  if (typeof value === 'number') {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    return [...cborHead(3, bytes.length), ...bytes];
  }
  if (value instanceof Uint8Array) {
    return [...cborHead(2, value.length), ...value];
  }
  if (Array.isArray(value)) {
    return [...cborHead(4, value.length), ...value.flatMap(cbor)];
  }
  return [...cborHead(5, value.size), ...[...value].flatMap(([k, v]) => [...cbor(k), ...cbor(v)])];
}

export function base64url(bytes: Uint8Array | ArrayBuffer) {
  return Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString(
    'base64url',
  );
}

function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/** WebCrypto signs ECDSA as r || s; WebAuthn wants it DER-encoded. */
function derSignature(raw: Uint8Array) {
  const integer = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let trimmed = bytes.slice(i);
    if (trimmed[0]! & 0x80) trimmed = concat(new Uint8Array([0]), trimmed);
    return concat(new Uint8Array([0x02, trimmed.length]), trimmed);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

/** The origin and relying party ID the API expects (API-083). */
export function appOrigin() {
  const url = new URL(env.APP_URL);
  return { origin: url.origin, rpId: url.hostname };
}

// Google Password Manager's AAGUID, which the API names (API-085).
export const GOOGLE_AAGUID = 'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4';

type CreationOptions = {
  challenge: string;
  rp: { id?: string };
  user: { id: string };
};

type RequestOptions = { challenge: string; rpId?: string };

export class SoftPasskey {
  counter: number;
  readonly credentialId = crypto.getRandomValues(new Uint8Array(16));
  userHandle: string | null = null;
  private keyPair: Promise<CryptoKeyPair>;

  constructor(readonly options: { counter?: number; aaguid?: string; backedUp?: boolean } = {}) {
    this.counter = options.counter ?? 0;
    this.keyPair = crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]) as Promise<CryptoKeyPair>;
  }

  get id() {
    return base64url(this.credentialId);
  }

  private flags(attested: boolean, userVerified = true) {
    // UP, UV, and BE + BS for a synced passkey; AT when credential data follows.
    let flags = 0x01 | (userVerified ? 0x04 : 0);
    if (this.options.backedUp !== false) flags |= 0x08 | 0x10;
    if (attested) flags |= 0x40;
    return flags;
  }

  private counterBytes() {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, this.counter);
    return bytes;
  }

  /** Answers creation options as `navigator.credentials.create` would. */
  async create(
    options: CreationOptions,
    overrides: { origin?: string; type?: string; rpId?: string; userVerified?: boolean } = {},
  ) {
    const { origin, rpId } = appOrigin();
    this.userHandle = options.user.id;
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({
        type: overrides.type ?? 'webauthn.create',
        challenge: options.challenge,
        origin: overrides.origin ?? origin,
        crossOrigin: false,
      }),
    );
    const jwk = await crypto.subtle.exportKey('jwk', (await this.keyPair).publicKey);
    const cose = new Map<CborValue, CborValue>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))],
    ]);
    const aaguid = new Uint8Array(
      Buffer.from(
        (this.options.aaguid ?? '00000000-0000-0000-0000-000000000000').replace(/-/g, ''),
        'hex',
      ),
    );
    const idLength = new Uint8Array([0, this.credentialId.length]);
    const authData = concat(
      await sha256(new TextEncoder().encode(overrides.rpId ?? options.rp.id ?? rpId)),
      new Uint8Array([this.flags(true, overrides.userVerified)]),
      this.counterBytes(),
      aaguid,
      idLength,
      this.credentialId,
      new Uint8Array(cbor(cose)),
    );
    const attestationObject = new Uint8Array(
      cbor(
        new Map<CborValue, CborValue>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      ),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: base64url(clientDataJSON),
        attestationObject: base64url(attestationObject),
        transports: ['internal', 'hybrid'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }

  /** Answers request options as `navigator.credentials.get` would, counting one more use. */
  async get(
    options: RequestOptions,
    overrides: {
      origin?: string;
      userHandle?: string | null;
      counter?: number;
      rpId?: string;
      userVerified?: boolean;
      /** Signs with this passkey's key instead, as a forger without the real one would. */
      signedBy?: SoftPasskey;
    } = {},
  ) {
    const { origin, rpId } = appOrigin();
    this.counter = overrides.counter ?? (this.counter > 0 ? this.counter + 1 : 0);
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: options.challenge,
        origin: overrides.origin ?? origin,
        crossOrigin: false,
      }),
    );
    const authData = concat(
      await sha256(new TextEncoder().encode(overrides.rpId ?? options.rpId ?? rpId)),
      new Uint8Array([this.flags(false, overrides.userVerified)]),
      this.counterBytes(),
    );
    const signed = concat(authData, await sha256(clientDataJSON));
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        (await (overrides.signedBy ?? this).keyPair).privateKey,
        signed,
      ),
    );
    const userHandle = overrides.userHandle === undefined ? this.userHandle : overrides.userHandle;
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: base64url(clientDataJSON),
        authenticatorData: base64url(authData),
        signature: base64url(derSignature(raw)),
        ...(userHandle ? { userHandle } : {}),
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}

let clientNumber = 0;

/** Sends what follows from another address, so that tests don't share one per-IP rate limit. */
export function useNewClientIp() {
  clientNumber += 1;
}

export function request(method: string, path: string, body?: unknown, cookie?: string) {
  return SELF.fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': `198.51.100.${clientNumber}`,
      ...(cookie ? { Cookie: `refresh_token=${cookie}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function postJson(path: string, body: unknown, cookie?: string) {
  return request('POST', path, body, cookie);
}

export async function challenge(
  purpose: 'signup' | 'login' | 'add' | 'reauth',
  extra: { email?: string; name?: string; cookie?: string } = {},
) {
  const { cookie, ...rest } = extra;
  const res = await postJson('/passkey/challenge', { purpose, ...rest }, cookie);
  if (res.status !== 200) {
    throw new Error(`challenge failed: ${res.status} ${await res.text()}`);
  }
  return ((await res.json()) as { options: CreationOptions & RequestOptions }).options;
}

/** The keys of a signup, the private ones as if encrypted with the passkey's wrapping key. */
export async function passkeySignupBody(email: string, credential: unknown, extra = {}) {
  return {
    email,
    turnstile_token: TEST_TURNSTILE_TOKEN,
    pub_key: await publicKeyFor(email),
    xwing_pub_key: await xwingPublicKeyFor(email),
    passkey: {
      credential,
      encrypted_priv_key: Buffer.from(`passkey-priv:${email}`).toString('base64'),
      encrypted_xwing_priv_key: Buffer.from(`passkey-xwing-priv:${email}`).toString('base64'),
    },
    ...extra,
  };
}

export function cookieFrom(res: Response) {
  return (res.headers.get('set-cookie') ?? '').match(/refresh_token=([^;]*)/)?.[1];
}

/** Signs up with a new passkey, and returns the passkey, the session cookie and the user ID. */
export async function signUpWithPasskey(email: string, passkey = new SoftPasskey()) {
  const options = await challenge('signup', { email });
  const res = await postJson(
    '/signup',
    await passkeySignupBody(email, await passkey.create(options)),
  );
  if (res.status !== 200)
    throw new Error(`passkey signup failed: ${res.status} ${await res.text()}`);
  const { user } = (await res.json()) as { user: { id: string } };
  return { passkey, cookie: cookieFrom(res)!, userId: user.id };
}

/** The body of `POST /passkey` for a new passkey on the account signed in with `cookie`. */
export async function addPasskeyBody(
  cookie: string,
  passkey: SoftPasskey,
  proof: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  const options = await challenge('add', { cookie });
  return {
    credential: await passkey.create(options),
    encrypted_priv_key: Buffer.from('added-priv').toString('base64'),
    encrypted_xwing_priv_key: Buffer.from('added-xwing-priv').toString('base64'),
    ...proof,
    ...extra,
  };
}

/** A `passkey_check` answering a new `reauth` challenge (API-050, API-085). */
export async function passkeyCheck(cookie: string, passkey: SoftPasskey) {
  const options = await challenge('reauth', { cookie });
  return { passkey_check: { credential: await passkey.get(options) } };
}
