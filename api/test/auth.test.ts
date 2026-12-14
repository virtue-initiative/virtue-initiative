import { describe, it, expect } from 'vitest';
import { generatePasswordSalt, hashPasswordAuth, verifyPasswordAuth } from '../src/lib/password';
import { assertTokenPurpose, generateOpaqueToken } from '../src/lib/tokens';

describe('Password auth hashing (API-016)', () => {
  it('hashes and verifies correct password auth material', async () => {
    const passwordAuth = new TextEncoder().encode('hunter2-auth');
    const hash = await hashPasswordAuth(passwordAuth);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await verifyPasswordAuth(passwordAuth, hash)).toBe(true);
  });

  it('rejects different password auth material', async () => {
    const hash = await hashPasswordAuth(new TextEncoder().encode('hunter2-auth'));
    expect(await verifyPasswordAuth(new TextEncoder().encode('wrong-auth'), hash)).toBe(false);
  });

  it('produces a unique random password salt each time', () => {
    const first = generatePasswordSalt();
    const second = generatePasswordSalt();
    expect(first).toHaveLength(16);
    expect(second).toHaveLength(16);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
  });
});

describe('Opaque token purpose prefixes (API-002)', () => {
  it('prefixes generated tokens by purpose', () => {
    expect(generateOpaqueToken('web_session')).toMatch(/^wst_/);
    expect(generateOpaqueToken('device_session')).toMatch(/^dst_/);
    expect(generateOpaqueToken('signup')).toMatch(/^sut_/);
    expect(generateOpaqueToken('email_change')).toMatch(/^ect_/);
    expect(generateOpaqueToken('email_verification')).toMatch(/^evt_/);
    expect(generateOpaqueToken('password_reset')).toMatch(/^prt_/);
    expect(generateOpaqueToken('partner_invite')).toMatch(/^pit_/);
  });

  it('accepts a token whose prefix matches the asserted purpose', () => {
    const token = generateOpaqueToken('web_session');
    expect(() => assertTokenPurpose(token, 'web_session')).not.toThrow();
  });

  it('rejects a token whose prefix does not match the asserted purpose', () => {
    const token = generateOpaqueToken('device_session');
    expect(() => assertTokenPurpose(token, 'web_session')).toThrow();
  });

  it('rejects an unprefixed legacy-shaped token', () => {
    expect(() => assertTokenPurpose('just-some-opaque-string', 'web_session')).toThrow();
  });
});
