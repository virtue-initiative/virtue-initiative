import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { v4 as uuidv4 } from 'uuid';
import {
  addPasskeySchema,
  passkeyChallengeSchema,
  renamePasskeySchema,
} from '../../../shared-web/types';
import { authenticateWebSession, bearerToken, findSession } from '../middleware/auth';
import { rateLimitBySubject } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  addPasskey,
  deletePasskey,
  findPasskeyByCredentialId,
  findUserById,
  findUserForPasswordChange,
  proofHolds,
  renamePasskey,
  uuidToBytes,
} from '../lib/db';
import { sendEmail } from '../lib/email';
import { renderPasskeyAddedTemplate } from '../lib/email/templates';
import { decodeBase64 } from '../lib/encoding';
import { apiError, invalidSession, rateLimited, type ErrorContext } from '../lib/errors';
import {
  authenticationOptions,
  checkUserPresence,
  defaultPasskeyName,
  registrationOptions,
  serializePasskey,
  verifyRegistration,
} from '../lib/passkeys';
import { Env, Variables } from '../types/bindings';

const passkeys = new Hono<{ Bindings: Env; Variables: Variables }>();

function accountNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'account_not_found',
    error: 'User account not found. Log in again.',
    status: 404,
  });
}

function passkeyNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'passkey_not_found',
    error: 'That passkey is not on your account. Reload the page and try again.',
    status: 404,
  });
}

/** API-010, API-085: a new passkey that failed the checks of API-083. */
export function passkeyInvalid(c: ErrorContext) {
  return apiError(c, {
    code: 'passkey_invalid',
    error: 'The passkey could not be checked. Try again.',
    status: 400,
  });
}

/** API-050, API-085: neither or both of the password and a passkey check. */
export function presenceProofInvalid(c: ErrorContext) {
  return apiError(c, {
    code: 'invalid_request',
    error: 'Confirm with your current password or a passkey, and try again.',
    status: 400,
  });
}

/** API-020, API-050, API-085: the password or passkey check failed. */
export function presenceProofFailed(c: ErrorContext, body: { passkey_check?: unknown }) {
  return apiError(c, {
    code: 'incorrect_password',
    error: body.passkey_check
      ? 'Your passkey could not be checked. Try again.'
      : 'Current password is incorrect. Check it and try again.',
    status: 403,
  });
}

function isUuid(value: string) {
  try {
    uuidToBytes(value);
    return true;
  } catch {
    return false;
  }
}

function nonEmptyBytes(value: string) {
  const bytes = decodeBase64(value);
  return bytes.byteLength > 0 ? bytes : null;
}

// API-084
passkeys.post('/challenge', validateZ('json', passkeyChallengeSchema), async (c) => {
  const { purpose, email, name } = c.req.valid('json');

  if (purpose === 'signup' || purpose === 'login') {
    const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
    if (!(await c.env.RATE_LIMITER.limit({ key: `ip:${ip}` })).success) {
      return rateLimited(c);
    }
    if (purpose === 'login') {
      return c.json({ options: await authenticationOptions(c.env, { purpose }) });
    }
    if (!email) {
      return apiError(c, {
        code: 'invalid_request',
        error: 'Enter your email address, and try again.',
        status: 400,
      });
    }
    return c.json({
      options: await registrationOptions(c.env, {
        purpose,
        email: email.trim().toLowerCase(),
        name: name?.trim() || undefined,
      }),
    });
  }

  const refreshToken = getCookie(c, 'refresh_token') ?? bearerToken(c);
  const session = refreshToken && (await findSession(c.env.DB, refreshToken, 'web'));
  if (!session) {
    return invalidSession(c);
  }
  const { success } = await c.env.RATE_LIMITER.limit({ key: session.id });
  if (!success) {
    return rateLimited(c);
  }
  const user = await findUserById(c.env.DB, session.id);
  if (!user) {
    return accountNotFound(c);
  }

  if (purpose === 'add') {
    return c.json({
      options: await registrationOptions(c.env, {
        purpose,
        userId: user.id,
        email: user.email,
        name: user.name,
      }),
    });
  }

  const options = await authenticationOptions(c.env, { purpose, userId: user.id });
  if (!options) {
    return apiError(c, {
      code: 'no_passkeys',
      error: 'Your account has no passkeys. Use your password instead.',
      status: 409,
    });
  }
  return c.json({ options });
});

// API-085
passkeys.post(
  '/',
  authenticateWebSession(),
  rateLimitBySubject(),
  validateZ('json', addPasskeySchema),
  async (c) => {
    const userId = c.get('sub');
    const body = c.req.valid('json');

    const user = await findUserForPasswordChange(c.env.DB, userId);
    if (!user) {
      return accountNotFound(c);
    }

    const proof = await checkUserPresence(c.env, user, body);
    if (proof === 'invalid') return presenceProofInvalid(c);
    if (proof === 'failed') return presenceProofFailed(c, body);

    const encryptedPrivKey = nonEmptyBytes(body.encrypted_priv_key);
    const encryptedXWingPrivKey = body.encrypted_xwing_priv_key
      ? nonEmptyBytes(body.encrypted_xwing_priv_key)
      : null;
    // API-085: without it, the X-Wing private key could not be opened with this passkey.
    if (!encryptedPrivKey || (user.xwing_pub_key && !encryptedXWingPrivKey)) {
      return apiError(c, {
        code: 'stale_key_material',
        error: 'Reload this page, then add the passkey again.',
        status: 400,
      });
    }

    const verified = await verifyRegistration(c.env, body.credential, 'add');
    if (!verified || verified.userId !== userId) {
      return passkeyInvalid(c);
    }

    const passkeyExists = () =>
      apiError(c, {
        code: 'passkey_exists',
        error: 'This passkey is already on an account.',
        status: 409,
      });
    if (await findPasskeyByCredentialId(c.env.DB, verified.credentialId)) {
      return passkeyExists();
    }

    const passkey = {
      id: uuidv4(),
      user_id: userId,
      credential_id: verified.credentialId,
      public_key: verified.publicKey,
      counter: verified.counter,
      transports: verified.transports,
      backed_up: verified.backedUp,
      name: body.name?.trim() || defaultPasskeyName(verified.aaguid),
      encrypted_priv_key: encryptedPrivKey,
      encrypted_xwing_priv_key: user.xwing_pub_key ? encryptedXWingPrivKey : null,
      created_at: Date.now(),
    };
    if (!(await addPasskey(c.env.DB, passkey, proof))) {
      // Another request stored the same credential ID since the check above.
      if (await findPasskeyByCredentialId(c.env.DB, verified.credentialId)) {
        return passkeyExists();
      }
      // A reset or password change since the proof was checked: these keys may be stale.
      const now = await findUserForPasswordChange(c.env.DB, userId);
      if (now?.password_hash !== user.password_hash) {
        return apiError(c, {
          code: 'stale_key_material',
          error: 'Your password or keys changed. Reload this page, then add the passkey again.',
          status: 409,
        });
      }
      // The passkey that confirmed this was removed since.
      if (!(await proofHolds(c.env.DB, userId, proof))) return presenceProofFailed(c, body);
      return apiError(c, {
        code: 'passkey_limit',
        error: 'Your account already has 20 passkeys. Remove one, then add this one again.',
        status: 409,
      });
    }

    try {
      const email = renderPasskeyAddedTemplate({
        appName: c.env.APP_NAME,
        appUrl: c.env.APP_URL,
        recipientName: user.name,
        passkeyName: passkey.name,
      });
      await sendEmail({
        env: c.env,
        db: c.env.DB,
        kind: 'passkey_added',
        recipient: user.email,
        subject: email.subject,
        text: email.text,
        html: email.html,
        related_user_id: userId,
        metadata: { purpose: 'passkey_added' },
      });
    } catch (error) {
      console.error('failed to send passkey-added email', error);
    }

    return c.json(
      serializePasskey({
        ...passkey,
        public_key: passkey.public_key.buffer as ArrayBuffer,
        transports: null,
        backed_up: passkey.backed_up ? 1 : 0,
        last_used_at: null,
      }),
    );
  },
);

// API-086
passkeys.patch(
  '/:id',
  authenticateWebSession(),
  rateLimitBySubject(),
  validateZ('json', renamePasskeySchema),
  async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return passkeyNotFound(c);
    const { name } = c.req.valid('json');
    if (!(await renamePasskey(c.env.DB, c.get('sub'), id, name))) {
      return passkeyNotFound(c);
    }
    return c.body(null, 204);
  },
);

// API-087
passkeys.delete('/:id', authenticateWebSession(), rateLimitBySubject(), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) return passkeyNotFound(c);
  const result = await deletePasskey(c.env.DB, c.get('sub'), id, c.get('sessionTokenHash'));
  if (result === 'not_found') return passkeyNotFound(c);
  if (result === 'last_sign_in_method') {
    return apiError(c, {
      code: 'last_sign_in_method',
      error:
        'This passkey is the only way into your account. Add a password or another passkey first.',
      status: 409,
    });
  }
  return c.body(null, 204);
});

export default passkeys;
