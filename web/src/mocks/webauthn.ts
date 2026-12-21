// A stand-in for the browser's WebAuthn, for tests (API-083). Each passkey has a secret, and its
// PRF output for an input is SHA-256(secret || input), so it is the same every time, as a real
// authenticator's is. Nothing here checks signatures: the API tests do that.

type FakePasskey = {
  id: Uint8Array<ArrayBuffer>;
  secret: Uint8Array<ArrayBuffer>;
  userId: ArrayBuffer;
};

export type FakeWebAuthnOptions = {
  /** What getClientCapabilities reports for PRF; undefined leaves the method out. */
  prfCapability?: boolean;
  /** `create` gives PRF output at once, only on a later `get`, or never. */
  prf?: 'on-create' | 'on-get' | 'never';
};

export class FakeWebAuthn {
  passkeys: FakePasskey[] = [];
  /** The passkey the user picks when the site lists none. */
  chosen = 0;
  /** Makes the next prompt fail as if the user closed it. */
  cancelNext = false;
  calls: { kind: 'create' | 'get'; options: Record<string, unknown> }[] = [];
  forgotten: string[] = [];

  constructor(readonly options: FakeWebAuthnOptions = {}) {}

  private async prfFor(passkey: FakePasskey, extensions: unknown) {
    const input = (extensions as { prf?: { eval?: { first?: Uint8Array } } } | undefined)?.prf?.eval
      ?.first;
    if (!input) return undefined;
    const joined = new Uint8Array(passkey.secret.length + input.length);
    joined.set(passkey.secret);
    joined.set(input, passkey.secret.length);
    return crypto.subtle.digest('SHA-256', joined);
  }

  private takeCancel() {
    if (!this.cancelNext) return;
    this.cancelNext = false;
    throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
  }

  async create({ publicKey }: { publicKey: PublicKeyCredentialCreationOptions }) {
    this.calls.push({ kind: 'create', options: publicKey as unknown as Record<string, unknown> });
    this.takeCancel();
    const passkey: FakePasskey = {
      id: crypto.getRandomValues(new Uint8Array(16)),
      secret: crypto.getRandomValues(new Uint8Array(32)),
      userId: publicKey.user.id as ArrayBuffer,
    };
    this.passkeys.push(passkey);
    const mode = this.options.prf ?? 'on-create';
    const output =
      mode === 'on-create' ? await this.prfFor(passkey, publicKey.extensions) : undefined;
    return {
      id: base64url(passkey.id),
      rawId: passkey.id.buffer,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        attestationObject: new Uint8Array([0xa0]).buffer,
        clientDataJSON: new TextEncoder().encode(
          JSON.stringify({ type: 'webauthn.create', challenge: 'x' }),
        ).buffer,
        getTransports: () => ['internal'],
      },
      getClientExtensionResults: () =>
        mode === 'never'
          ? { prf: { enabled: false } }
          : { prf: { enabled: true, ...(output ? { results: { first: output } } : {}) } },
    };
  }

  async get({ publicKey }: { publicKey: PublicKeyCredentialRequestOptions }) {
    this.calls.push({ kind: 'get', options: publicKey as unknown as Record<string, unknown> });
    this.takeCancel();
    const allowed = publicKey.allowCredentials ?? [];
    const passkey =
      allowed.length > 0
        ? this.passkeys.find((p) =>
            allowed.some((a) => base64url(new Uint8Array(a.id as ArrayBuffer)) === base64url(p.id)),
          )
        : this.passkeys[this.chosen];
    if (!passkey) {
      throw new DOMException('No passkey.', 'NotAllowedError');
    }
    const output =
      this.options.prf === 'never' ? undefined : await this.prfFor(passkey, publicKey.extensions);
    return {
      id: base64url(passkey.id),
      rawId: passkey.id.buffer,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        authenticatorData: new Uint8Array(37).buffer,
        clientDataJSON: new TextEncoder().encode(
          JSON.stringify({ type: 'webauthn.get', challenge: 'x' }),
        ).buffer,
        signature: new Uint8Array([1, 2, 3]).buffer,
        userHandle: passkey.userId,
      },
      getClientExtensionResults: () => (output ? { prf: { results: { first: output } } } : {}),
    };
  }

  /** Puts this fake in place of the browser's WebAuthn until `uninstall`. */
  install() {
    const fake = this;
    class FakePublicKeyCredential {
      static signalUnknownCredential({ credentialId }: { credentialId: string }) {
        fake.forgotten.push(credentialId);
        return Promise.resolve();
      }
    }
    if (this.options.prfCapability !== undefined) {
      Object.assign(FakePublicKeyCredential, {
        getClientCapabilities: () =>
          Promise.resolve({ 'extension:prf': this.options.prfCapability }),
      });
    }
    Object.defineProperty(globalThis, 'PublicKeyCredential', {
      value: FakePublicKeyCredential,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'credentials', {
      value: {
        create: (options: { publicKey: PublicKeyCredentialCreationOptions }) =>
          this.create(options),
        get: (options: { publicKey: PublicKeyCredentialRequestOptions }) => this.get(options),
      },
      configurable: true,
      writable: true,
    });
    return this;
  }

  static uninstall() {
    delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    delete (navigator as { credentials?: unknown }).credentials;
  }
}

export function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Creation options as the API would send them for `signup` or `add` (API-084). */
export function creationOptions(userId = new Uint8Array(16)) {
  return {
    challenge: base64url(crypto.getRandomValues(new Uint8Array(32))),
    rp: { id: 'localhost', name: 'Virtue' },
    user: { id: base64url(userId), name: 'test@example.com', displayName: 'test@example.com' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    attestation: 'none',
  };
}

/** Request options as the API would send them for `login` or `reauth` (API-084). */
export function requestOptions(allowCredentials: string[] = []) {
  return {
    challenge: base64url(crypto.getRandomValues(new Uint8Array(32))),
    rpId: 'localhost',
    userVerification: 'required',
    allowCredentials: allowCredentials.map((id) => ({ type: 'public-key', id })),
  };
}
