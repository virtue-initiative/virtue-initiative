import { Context, Hono } from 'hono';
import { getCookie, deleteCookie, setCookie } from 'hono/cookie';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { authenticateWebSession, bearerToken, findSession } from '../middleware/auth';
import { rateLimitBySubject, rateLimitByIp } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  addXWingKeyIfMissing,
  changeUserPassword,
  createSessionRecord,
  createUser,
  createUserWithPasskey,
  findPasskeyByCredentialId,
  deleteEmailBouncesByEmail,
  deleteUserById,
  deleteSessionByRefreshTokenHash,
  findEmailTokenByHash,
  findPartnerByInviteTokenHash,
  findPermanentEmailBounce,
  findUserByEmail,
  findUserById,
  findUserForPasswordChange,
  listPasskeys,
  proofHolds,
  NO_PASSWORD_HASH,
  updateUser,
  changeUserEmail,
  consumeEmailToken,
  resetUserPassword,
} from '../lib/db';
import {
  checkUserPresence,
  defaultPasskeyName,
  serializePasskey,
  verifyAuthentication,
  verifyRegistration,
} from '../lib/passkeys';
import { passkeyInvalid, presenceProofFailed, presenceProofInvalid } from './passkeys';
import {
  renderEmailInUseTemplate,
  renderEmailChangeRequestedTemplate,
  renderPasswordChangedTemplate,
  renderPasswordResetTemplate,
} from '../lib/email/templates';
import { notifyWatchersAboutDnsFilterCheck } from '../lib/dns-filter-alerts';
import { servesHttps } from '../lib/dns-filter-domain';
import { sendEmail } from '../lib/email';
import { decodeBase64, encodeBase64 } from '../lib/encoding';
import { EMAIL_VERIFICATION_TTL_MS, PASSWORD_RESET_TTL_MS } from '../lib/email-domain';
import { issueEmailToken } from '../lib/email-tokens';
import {
  confirmEmail,
  sendConfirmationEmail,
  sendVerificationEmail,
} from '../lib/email-verification';
import { isUsableX25519PublicKey, isUsableXWingPublicKey } from '../lib/public-keys';
import { enabledFeatureFlags } from '../lib/feature-flags';
import { serializeUser } from '../lib/serializers';
import {
  signupSchema,
  signupValidateSchema,
  loginMaterialQuerySchema,
  loginSchema,
  verifyEmailSchema,
  passwordResetRequestSchema,
  passwordResetValidateSchema,
  passwordResetSchema,
  updateUserSchema,
  isValidTimezone,
  changePasswordSchema,
  deleteUserSchema,
  type SignupResponse,
  type EmailVerifyResponse,
  type UpdateUserResponse,
} from '../../../shared-web/types';
import {
  CURRENT_HASH_PARAMS,
  HASH_PARAMS_VERSION,
  generatePasswordSalt,
  hashPasswordAuth,
  madeUpPasswordSalt,
} from '../lib/password';
import { generateOpaqueToken, hasTokenPurpose, hashOpaqueToken } from '../lib/tokens';
import { Env, Variables } from '../types/bindings';
import { verifyUserCredentials } from '../lib/credentials';
import {
  addConfirmedNewsletterSignup,
  fillNewsletterLocation,
  requestLocation,
} from '../lib/newsletter';
import { verifyTurnstile } from '../lib/turnstile';
import {
  apiError,
  emailLimitReached,
  type ErrorContext,
  internalError,
  invalidRequest,
} from '../lib/errors';

function accountNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'account_not_found',
    error: 'User account not found. Log in again.',
    status: 404,
  });
}

function invalidSignupToken(c: ErrorContext) {
  return apiError(c, {
    code: 'invalid_token',
    error: 'Invalid or expired verification token. Sign up again with your email address.',
    status: 400,
  });
}

// API-056: an email was not sent because the address has a permanent bounce.
function emailBounced(c: ErrorContext) {
  return apiError(c, {
    code: 'email_bounced',
    error:
      'Email to this address bounced, so we did not send another one. Use a different email address.',
    status: 422,
  });
}

const auth = new Hono<{ Bindings: Env; Variables: Variables }>();
const REFRESH_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;

function buildHashParamsResponse() {
  return { ...CURRENT_HASH_PARAMS };
}

// Decodes a base64 field and rejects it unless it's exactly `length` bytes,
// replacing the old hand-rolled decode+length checks with a Zod schema so
// failures get the same aggregated error shape as the rest of the API.
function base64Bytes(length: number, label: string) {
  return z.base64().transform((value, ctx) => {
    const decoded = decodeBase64(value);
    if (new Uint8Array(decoded).byteLength !== length) {
      ctx.addIssue({ code: 'custom', message: `${label} must be ${length} bytes` });
      return z.NEVER;
    }
    return decoded;
  });
}

function base64NonEmpty(label: string) {
  return z.base64().transform((value, ctx) => {
    const decoded = decodeBase64(value);
    if (new Uint8Array(decoded).byteLength === 0) {
      ctx.addIssue({ code: 'custom', message: `${label} must not be empty` });
      return z.NEVER;
    }
    return decoded;
  });
}

// BATCH-005: each suite's public key, by its size and by whether a device can seal to it.
const x25519PubKey = base64Bytes(32, 'pub_key').refine(
  (key) => isUsableX25519PublicKey(new Uint8Array(key)),
  'pub_key is not a valid key',
);
const xwingPubKey = base64Bytes(1216, 'xwing_pub_key').refine(
  (key) => isUsableXWingPublicKey(new Uint8Array(key)),
  'xwing_pub_key is not a valid key',
);
const encryptedXWingPrivKey = base64NonEmpty('encrypted_xwing_priv_key');

const keyMaterialSchema = z.object({
  password_auth: base64Bytes(32, 'password_auth'),
  password_salt: base64Bytes(CURRENT_HASH_PARAMS.salt_length, 'password_salt'),
  pub_key: x25519PubKey,
  encrypted_priv_key: base64NonEmpty('encrypted_priv_key'),
  xwing_pub_key: xwingPubKey,
  encrypted_xwing_priv_key: encryptedXWingPrivKey,
});

// The shared schemas check each field is base64; these also decode them and check their lengths.
const loginRequestSchema = loginSchema
  .extend({
    xwing_pub_key: xwingPubKey.optional(),
    encrypted_xwing_priv_key: encryptedXWingPrivKey.optional(),
  })
  // API-016: `email` and `password_auth`, or a passkey, and never both.
  .refine(
    (body) =>
      body.passkey !== undefined
        ? body.email === undefined && body.password_auth === undefined
        : body.email !== undefined && body.password_auth !== undefined,
    { message: 'Send email and password_auth, or passkey' },
  );

// `current_password_auth` stays base64 here: checkUserPresence decodes it (API-050).
const changePasswordRequestSchema = changePasswordSchema.extend({
  password_auth: base64Bytes(32, 'password_auth'),
  password_salt: base64Bytes(CURRENT_HASH_PARAMS.salt_length, 'password_salt'),
  encrypted_priv_key: base64NonEmpty('encrypted_priv_key'),
  encrypted_xwing_priv_key: encryptedXWingPrivKey.optional(),
});

/** With `proof`, creates nothing if that password or passkey is no longer the account's. */
async function createSession(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  userId: string,
  proof: { password_hash?: string; passkey_id?: string } = {},
): Promise<string | null> {
  const refreshToken = generateOpaqueToken('web_session');
  const now = Date.now();

  const created = await createSessionRecord(c.env.DB, {
    session_type: 'web',
    user_id: userId,
    refresh_token_hash: hashOpaqueToken(refreshToken),
    expires_at: now + REFRESH_TOKEN_TTL_SECONDS * 1000,
    created_at: now,
    ...proof,
  });
  if (created.meta.changes === 0) return null;

  setCookie(c, 'refresh_token', refreshToken, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: true,
    path: '/',
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  });

  return refreshToken;
}

async function sendEmailInUseNotice(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
) {
  const forgotPasswordUrl = `${c.env.APP_URL}/forgot-password`;
  const email = renderEmailInUseTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    forgotPasswordUrl,
  });

  return sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'email_in_use_notice',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    metadata: { purpose: 'email_in_use', forgotPasswordUrl },
  });
}

async function sendPasswordResetEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
) {
  const issued = await issueEmailToken(c.env.DB, user, 'password_reset', PASSWORD_RESET_TTL_MS);
  // The account moved to another address since it was looked up.
  if (!issued) return;
  const { id: tokenId, token } = issued;
  const resetUrl = `${c.env.APP_URL}/forgot-password?token=${encodeURIComponent(token)}`;
  const email = renderPasswordResetTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    resetUrl,
  });

  await sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'password_reset',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    email_token_id: tokenId,
    metadata: { purpose: 'password_reset', resetUrl },
  });
}

async function sendPasswordChangedEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
) {
  const forgotPasswordUrl = `${c.env.APP_URL}/forgot-password`;
  const email = renderPasswordChangedTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    forgotPasswordUrl,
    passkeyNames: (await listPasskeys(c.env.DB, user.id)).map((passkey) => passkey.name),
  });

  await sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'password_changed',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    metadata: { purpose: 'password_changed', forgotPasswordUrl },
  });
}

/** API-020: tells the address an account is about to leave, while its owner can still stop it. */
async function sendEmailChangeRequestedEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
  newEmail: string,
) {
  const forgotPasswordUrl = `${c.env.APP_URL}/forgot-password`;
  const email = renderEmailChangeRequestedTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    newEmail,
    forgotPasswordUrl,
  });

  await sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'email_change_requested',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    metadata: { purpose: 'email_change_requested', forgotPasswordUrl },
  });
}

type EmailTokenRecord = NonNullable<Awaited<ReturnType<typeof getValidTokenRecord>>>;

async function getValidTokenRecord(
  db: D1Database,
  rawToken: string,
  purpose: 'email_change' | 'email_verification' | 'password_reset' | 'signup',
) {
  if (!hasTokenPurpose(rawToken, purpose)) {
    return null;
  }

  const token = await findEmailTokenByHash(db, hashOpaqueToken(rawToken), purpose);
  if (!token || token.consumed_at || token.expires_at < Date.now()) {
    return null;
  }
  if (token.purpose !== 'signup' && !token.user_id) {
    return null;
  }
  return token;
}

auth.get('/user/login-material', validateZ('query', loginMaterialQuerySchema), async (c) => {
  const { email } = c.req.valid('query');

  if (!email) {
    return c.json({ params: buildHashParamsResponse() });
  }

  const normalizedEmail = email.trim().toLowerCase();
  // API-015: computed for every email, so a real account takes the same work as an unknown one.
  const madeUpSalt = await madeUpPasswordSalt(c.env.LOGIN_SALT_SECRET, normalizedEmail);
  const user = await findUserByEmail(c.env.DB, normalizedEmail);

  return c.json({
    password_salt: encodeBase64(user?.password_salt ?? madeUpSalt),
    params: buildHashParamsResponse(),
  });
});

auth.post('/signup/validate', validateZ('json', signupValidateSchema), async (c) => {
  const { token } = c.req.valid('json');
  const record = await getValidTokenRecord(c.env.DB, token, 'signup');

  if (!record) {
    return invalidSignupToken(c);
  }

  const existingUser = await findUserByEmail(c.env.DB, record.email);
  if (existingUser) {
    return invalidSignupToken(c);
  }

  return c.json({ email: record.email });
});

/** API-010: whether the token is a pending invite that was emailed to this address. */
async function isInviteTo(db: D1Database, token: string | undefined, email: string) {
  if (!token || !hasTokenPurpose(token, 'partner_invite')) return false;
  const invite = await findPartnerByInviteTokenHash(db, hashOpaqueToken(token));
  return (
    invite?.status === 'pending' &&
    !invite.invite_consumed_at &&
    (invite.invite_expires_at ?? 0) > Date.now() &&
    invite.watcher_email === email
  );
}

// API-010: the keys of an account made with a passkey, encrypted with that passkey's wrapping key.
const passkeyKeyMaterialSchema = z.object({
  pub_key: base64Bytes(32, 'pub_key'),
  encrypted_priv_key: base64NonEmpty('encrypted_priv_key'),
  xwing_pub_key: xwingPubKey,
  encrypted_xwing_priv_key: encryptedXWingPrivKey,
});

auth.post('/signup', validateZ('json', signupSchema), async (c) => {
  const body = c.req.valid('json');
  const { name, newsletter_opt_in, timezone } = body;

  // API-010: the four password fields, or a passkey, and never both.
  const hasPasswordFields = (
    ['password_auth', 'password_salt', 'encrypted_priv_key', 'encrypted_xwing_priv_key'] as const
  ).some((field) => body[field] !== undefined);
  if (hasPasswordFields === (body.passkey !== undefined)) {
    return apiError(c, {
      code: 'invalid_request',
      error: 'Choose a password or a passkey for your account, and try again.',
      status: 400,
    });
  }
  const decoded = passkeyKeyMaterialSchema.safeParse(
    body.passkey
      ? {
          pub_key: body.pub_key,
          xwing_pub_key: body.xwing_pub_key,
          encrypted_priv_key: body.passkey.encrypted_priv_key,
          encrypted_xwing_priv_key: body.passkey.encrypted_xwing_priv_key,
        }
      : body,
  );
  if (!decoded.success) {
    return invalidRequest(c, decoded.error);
  }
  const password = body.passkey ? null : keyMaterialSchema.safeParse(body);
  if (password && !password.success) {
    return invalidRequest(c, password.error);
  }

  let email: string;
  let confirmed: boolean;
  // API-010: a link emailed by an earlier version, which already proves the address.
  let linkToken: EmailTokenRecord | null = null;

  if ('verification_token' in body) {
    linkToken = await getValidTokenRecord(c.env.DB, body.verification_token, 'signup');
    if (!linkToken) {
      return invalidSignupToken(c);
    }
    email = linkToken.email;
    confirmed = true;
  } else {
    if (
      !(await verifyTurnstile(
        c.env.TURNSTILE_SECRET_KEY,
        body.turnstile_token,
        c.req.header('CF-Connecting-IP'),
      ))
    ) {
      return apiError(c, {
        code: 'turnstile_failed',
        error: 'We could not verify that you are human. Reload the page and try again.',
        status: 403,
      });
    }

    email = body.email.trim().toLowerCase();
    // Checked before the account lookup, so the answer is the same whether or not the
    // address has an account.
    if (await findPermanentEmailBounce(c.env.DB, email)) {
      return emailBounced(c);
    }
    confirmed = await isInviteTo(c.env.DB, body.partner_invite_token, email);
  }

  const profile = {
    email,
    passwordParamsVersion: HASH_PARAMS_VERSION,
    pub_key: decoded.data.pub_key,
    xwing_pub_key: decoded.data.xwing_pub_key,
    name,
    email_verified: confirmed,
    newsletter_pending: !confirmed && newsletter_opt_in === true,
    timezone: isValidTimezone(timezone) ? timezone : undefined,
  };
  let userId = uuidv4();
  let created: boolean | null = false;
  if (await findUserByEmail(c.env.DB, email)) {
    created = false;
  } else if (body.passkey) {
    // API-010: checked once the address may have an account, and before anything is created.
    const verified = await verifyRegistration(c.env, body.passkey.credential, 'signup');
    if (!verified) {
      return passkeyInvalid(c);
    }
    userId = verified.userId;
    const passkeyExists = () =>
      apiError(c, {
        code: 'passkey_exists',
        error: 'This passkey is already on an account. Log in with it instead.',
        status: 409,
      });
    if (await findPasskeyByCredentialId(c.env.DB, verified.credentialId)) {
      return passkeyExists();
    }
    created = await createUserWithPasskey(
      c.env.DB,
      {
        ...profile,
        id: userId,
        // API-083: no password yet, but a salt like any other account's.
        passwordHash: NO_PASSWORD_HASH,
        passwordSalt: generatePasswordSalt(),
        encrypted_priv_key: null,
        encrypted_xwing_priv_key: null,
      },
      {
        id: uuidv4(),
        user_id: userId,
        credential_id: verified.credentialId,
        public_key: verified.publicKey,
        counter: verified.counter,
        transports: verified.transports,
        backed_up: verified.backedUp,
        name: body.passkey.name?.trim() || defaultPasskeyName(verified.aaguid),
        encrypted_priv_key: decoded.data.encrypted_priv_key,
        encrypted_xwing_priv_key: decoded.data.encrypted_xwing_priv_key,
        created_at: Date.now(),
      },
    ).catch(async (err: unknown) => {
      // Another request stored the same credential ID since the check above, which fails the
      // whole batch, so nothing was created.
      if (await findPasskeyByCredentialId(c.env.DB, verified.credentialId)) return null;
      throw err;
    });
    if (created === null) {
      return passkeyExists();
    }
  } else if (password?.success) {
    created = await createUser(c.env.DB, {
      ...profile,
      id: userId,
      passwordHash: await hashPasswordAuth(password.data.password_auth),
      passwordSalt: password.data.password_salt,
      encrypted_priv_key: decoded.data.encrypted_priv_key,
      encrypted_xwing_priv_key: decoded.data.encrypted_xwing_priv_key,
    });
  }

  if (linkToken) {
    await consumeEmailToken(c.env.DB, linkToken, Date.now());
  }
  if (!created) {
    return linkToken
      ? invalidSignupToken(c)
      : apiError(c, {
          code: 'account_exists',
          error: 'An account with this email already exists.',
          status: 409,
        });
  }

  if (confirmed) {
    await deleteEmailBouncesByEmail(c.env.DB, email);
    if (newsletter_opt_in === true) {
      await addConfirmedNewsletterSignup(c.env, email, requestLocation(c.req.raw));
    }
  } else {
    try {
      await sendConfirmationEmail(c, { id: userId, email });
    } catch (err) {
      // API-010: the account exists, and the app offers to send it again.
      console.error('[signup] failed to send confirmation email', err);
    }
  }

  await createSession(c, userId);

  return c.json<SignupResponse>(
    { user: { id: userId, email, email_verified: confirmed, ...(name ? { name } : {}) } },
    200,
  );
});

auth.post('/login', validateZ('json', loginRequestSchema), async (c) => {
  const { email, password_auth, passkey, timezone, xwing_pub_key, encrypted_xwing_priv_key } =
    c.req.valid('json');

  let user: { id: string; email: string } | null = null;
  let proof: { password_hash: string } | { passkey_id: string } | null = null;
  if (passkey) {
    const used = await verifyAuthentication(c.env, passkey.credential, 'login');
    const owner = used && (await findUserById(c.env.DB, used.user_id));
    if (owner) {
      user = owner;
      proof = { passkey_id: used.id };
    }
  } else {
    const result = await verifyUserCredentials(c.env.DB, email!, password_auth!);
    if (result.status === 'ok') {
      user = result.user;
      proof = { password_hash: result.user.password_hash };
    }
  }

  const refused = () =>
    apiError(c, {
      code: 'invalid_credentials',
      error: passkey
        ? 'That passkey could not sign you in. Try again.'
        : 'Wrong email or password.',
      status: 401,
    });
  if (!user || !proof) return refused();

  // API-016: an unknown timezone is ignored rather than failing the login.
  if (isValidTimezone(timezone)) {
    await updateUser(c.env.DB, user.id, { settings: { timezone } });
  }

  // API-016: gives an account from before X-Wing its key, now that the password is proven.
  if ('password_hash' in proof && xwing_pub_key && encrypted_xwing_priv_key) {
    await addXWingKeyIfMissing(c.env.DB, user.id, proof.password_hash, {
      xwing_pub_key,
      encrypted_xwing_priv_key,
    });
  }

  await fillNewsletterLocation(c.env, user.email, requestLocation(c.req.raw));

  // A reset, a password change or removing the passkey since the check ended every session.
  if (!(await createSession(c, user.id, proof))) return refused();
  return c.body(null, 204);
});

auth.post('/logout', async (c) => {
  let deleteFailed = false;
  for (const refreshToken of [getCookie(c, 'refresh_token'), bearerToken(c)]) {
    // A malformed or foreign-purpose token has nothing to delete.
    if (!refreshToken || !hasTokenPurpose(refreshToken, 'web_session')) continue;
    try {
      await deleteSessionByRefreshTokenHash(c.env.DB, hashOpaqueToken(refreshToken));
    } catch (err) {
      console.error('[logout] failed to delete session', err);
      deleteFailed = true;
    }
  }
  deleteCookie(c, 'refresh_token', { path: '/' });
  // API-018: the session is still valid, so this is not a successful logout.
  if (deleteFailed) {
    return internalError(c);
  }
  return c.body(null, 204);
});

auth.get('/user', authenticateWebSession(), async (c) => {
  const user = await findUserById(c.env.DB, c.get('sub'));

  if (!user) {
    return accountNotFound(c);
  }

  const [flags, passkeys] = await Promise.all([
    enabledFeatureFlags(c.env.DB, user.id, user.feature_flags),
    listPasskeys(c.env.DB, user.id),
  ]);
  return c.json(serializeUser(user, flags, passkeys.map(serializePasskey)));
});

auth.patch(
  '/user',
  authenticateWebSession(),
  rateLimitBySubject(),
  validateZ('json', updateUserSchema),
  async (c) => {
    const userId = c.get('sub');
    // API-020: key material is deliberately not accepted here; see POST /user/password.
    const body = c.req.valid('json');
    const { email, name, settings, dns_filter_domain } = body;
    const normalizedEmail = email?.trim().toLowerCase();
    const user = await findUserById(c.env.DB, userId);

    if (!user) {
      return accountNotFound(c);
    }

    // API-020: a new domain must have a website, or no device check on it would ever alert.
    if (
      dns_filter_domain &&
      dns_filter_domain !== user.dns_filter_domain &&
      !(await servesHttps(dns_filter_domain))
    ) {
      return apiError(c, {
        code: 'invalid_dns_filter_domain',
        error: `Virtue could not open https://${dns_filter_domain}. Use a domain with a working website, such as example.net.`,
        status: 400,
      });
    }

    const emailChanged = Boolean(normalizedEmail && normalizedEmail !== user.email);
    let changeToken: Awaited<ReturnType<typeof issueEmailToken>> = null;
    if (emailChanged) {
      // API-020: whoever controls the email can reset the password, so a session is not enough.
      const account = await findUserForPasswordChange(c.env.DB, userId);
      const proof = account ? await checkUserPresence(c.env, account, body) : 'failed';
      if (proof === 'invalid' || proof === 'failed') return presenceProofFailed(c, body);
      // API-077: before anything is saved. An address with an account counts too, though its token
      // is never sent, or a limited answer would tell which addresses have one.
      const limited = user.email_verified !== 1;
      changeToken = await issueEmailToken(
        c.env.DB,
        { id: userId, email: normalizedEmail! },
        'email_change',
        EMAIL_VERIFICATION_TTL_MS,
        { limited, proof },
      );
      if (!changeToken) {
        // Either the limit, or the password or passkey is no longer the account's.
        return limited && (await proofHolds(c.env.DB, userId, proof))
          ? emailLimitReached(c)
          : presenceProofFailed(c, body);
      }
    }

    await updateUser(c.env.DB, userId, { name, settings, dns_filter_domain });

    // API-020: clearing or replacing the check domain alerts partners at once.
    const previousDomain = user.dns_filter_domain;
    if (dns_filter_domain !== undefined && previousDomain && dns_filter_domain !== previousDomain) {
      await notifyWatchersAboutDnsFilterCheck(
        c.env.DB,
        c.env,
        userId,
        dns_filter_domain === null
          ? { kind: 'cleared', domain: previousDomain }
          : { kind: 'changed', domain: previousDomain, newDomain: dns_filter_domain },
      );
    }

    let emailBounced = false;
    if (changeToken) {
      // First, so that a client that hangs up can't get the link without the warning.
      if (user.email_verified === 1) {
        try {
          await sendEmailChangeRequestedEmail(c, user, normalizedEmail!);
        } catch (err) {
          console.error('[auth] failed to send the email change notice', err);
        }
      }
      const existingUser = await findUserByEmail(c.env.DB, normalizedEmail!);
      if (existingUser && existingUser.id !== userId) {
        // Don't send the token — just let the actual owner know, and tell the
        // requester the same thing a successful request would say (mirrors
        // POST /password-reset's generic 204 pattern).
        const sent = await sendEmailInUseNotice(c, existingUser);
        emailBounced = Boolean(sent.bounce_id);
      } else {
        const sent = await sendVerificationEmail(
          c,
          { id: userId, email: normalizedEmail!, name: name ?? user.name },
          changeToken,
        );
        emailBounced = Boolean(sent.bounce_id);
      }
    }

    return c.json<UpdateUserResponse>({
      ok: true,
      ...(emailChanged
        ? {
            email_verification_required: true,
            pending_email: normalizedEmail,
            ...(emailBounced ? { email_bounced: true } : {}),
          }
        : {}),
    });
  },
);

// API-050: change the password while keeping the user's key pair, so batches
// wrapped for the existing pub_key stay readable.
auth.post(
  '/user/password',
  authenticateWebSession(),
  rateLimitBySubject(),
  validateZ('json', changePasswordRequestSchema),
  async (c) => {
    const userId = c.get('sub');
    const body = c.req.valid('json');

    const user = await findUserForPasswordChange(c.env.DB, userId);
    if (!user) {
      return accountNotFound(c);
    }

    // API-050: the current password, or one of the account's passkeys.
    const proof = await checkUserPresence(c.env, user, body);
    if (proof === 'invalid') return presenceProofInvalid(c);
    if (proof === 'failed') return presenceProofFailed(c, body);

    // API-050: without it, that private key would stay under the old password and be lost.
    if (user.xwing_pub_key && !body.encrypted_xwing_priv_key) {
      return apiError(c, {
        code: 'stale_key_material',
        error: 'Reload this page, then change your password again.',
        status: 400,
      });
    }

    const changed = await changeUserPassword(c.env.DB, userId, {
      proof,
      password_hash: await hashPasswordAuth(body.password_auth),
      password_salt: body.password_salt,
      password_params_version: HASH_PARAMS_VERSION,
      encrypted_priv_key: body.encrypted_priv_key,
      encrypted_xwing_priv_key: user.xwing_pub_key ? body.encrypted_xwing_priv_key! : null,
      keep_refresh_token_hash: c.get('sessionTokenHash'),
    });
    if (!changed) {
      // Another request changed the password, or removed the passkey, since our check.
      return presenceProofFailed(c, body);
    }

    try {
      await sendPasswordChangedEmail(c, user);
    } catch (error) {
      console.error('failed to send password-changed email', error);
    }

    return c.body(null, 204);
  },
);

auth.delete('/user', authenticateWebSession(), validateZ('query', deleteUserSchema), async (c) => {
  const userId = c.get('sub');
  const { confirm_email } = c.req.valid('query');
  const user = await findUserById(c.env.DB, userId);

  if (!user) {
    return accountNotFound(c);
  }

  if (confirm_email.trim().toLowerCase() !== user.email) {
    return apiError(c, {
      code: 'email_mismatch',
      error: 'Confirmation email does not match your account email. Type it again.',
      status: 400,
    });
  }

  // R2 batch blobs age out via a bucket lifecycle rule independent of D1 row
  // lifetime, so there's nothing to clean up here beyond the cascading D1 delete.
  await deleteUserById(c.env.DB, userId);

  deleteCookie(c, 'refresh_token', { path: '/' });
  return c.body(null, 204);
});

auth.post('/email-verification/validate', validateZ('json', verifyEmailSchema), async (c) => {
  const { token } = c.req.valid('json');

  const purpose = hasTokenPurpose(token, 'email_change') ? 'email_change' : 'email_verification';

  const record = await getValidTokenRecord(c.env.DB, token, purpose);

  if (!record || !record.user_id) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const userId = record.user_id;

  // API-017: only the account's own session may confirm its address.
  if (purpose === 'email_verification') {
    const refreshToken = getCookie(c, 'refresh_token') ?? bearerToken(c);
    const session = refreshToken && (await findSession(c.env.DB, refreshToken, 'web'));
    if (!session || session.id !== userId) {
      return apiError(c, {
        code: 'sign_in_to_confirm',
        error: 'Sign in to the account you made with this email address to confirm it.',
        status: 403,
      });
    }
    if (!(await confirmEmail(c, userId, record.email))) {
      return apiError(c, {
        code: 'invalid_token',
        error: 'Invalid or expired token. Request a new one and try again.',
        status: 400,
      });
    }
    await consumeEmailToken(c.env.DB, record, Date.now());
    return c.json<EmailVerifyResponse>({ ok: true, email: record.email, purpose });
  }

  const existingUser = await findUserByEmail(c.env.DB, record.email);
  if (existingUser && existingUser.id !== userId) {
    await consumeEmailToken(c.env.DB, record, Date.now());
    await sendEmailInUseNotice(c, existingUser);
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }
  // A password change or reset, or a second click, may have used up the link just now.
  if (!(await changeUserEmail(c.env.DB, { id: record.id, user_id: userId, email: record.email }))) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  await confirmEmail(c, userId, record.email);

  await createSession(c, userId);

  return c.json<EmailVerifyResponse>({
    ok: true,
    email: record.email,
    purpose,
  });
});

auth.post('/email-verification/send', authenticateWebSession(), rateLimitByIp(), async (c) => {
  const user = await findUserById(c.env.DB, c.get('sub'));
  if (!user) {
    return accountNotFound(c);
  }
  if (user.email_verified !== 1) {
    const sent = await sendConfirmationEmail(c, user);
    if (!sent) return emailLimitReached(c);
    if (sent.bounce_id) return emailBounced(c);
  }
  return c.body(null, 204);
});

auth.post(
  '/password-reset',
  rateLimitByIp(),
  validateZ('json', passwordResetRequestSchema),
  async (c) => {
    const { email } = c.req.valid('json');

    // API-012: runs after the response, so neither its timing nor a failure reveals the account.
    c.executionCtx.waitUntil(
      (async () => {
        const user = await findUserByEmail(c.env.DB, email.trim().toLowerCase());
        if (user) {
          await sendPasswordResetEmail(c, user);
        }
      })().catch((err) => console.error('[password-reset] failed to send reset email', err)),
    );

    return c.body(null, 204);
  },
);

auth.post('/password-reset/validate', validateZ('json', passwordResetValidateSchema), async (c) => {
  const { token } = c.req.valid('json');
  const record = await getValidTokenRecord(c.env.DB, token, 'password_reset');

  if (!record || !record.user_id) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const user = await findUserById(c.env.DB, record.user_id);
  if (!user) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  return c.json({
    ok: true,
    email: record.email,
  });
});

auth.post('/password-reset/finalize', validateZ('json', passwordResetSchema), async (c) => {
  const {
    token,
    password_auth,
    password_salt,
    pub_key,
    encrypted_priv_key,
    xwing_pub_key,
    encrypted_xwing_priv_key,
  } = c.req.valid('json');
  const record = await getValidTokenRecord(c.env.DB, token, 'password_reset');

  if (!record || !record.user_id) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const user = await findUserById(c.env.DB, record.user_id);
  if (!user) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const decoded = keyMaterialSchema.safeParse({
    password_auth,
    password_salt,
    pub_key,
    encrypted_priv_key,
    xwing_pub_key,
    encrypted_xwing_priv_key,
  });
  if (!decoded.success) {
    return invalidRequest(c, decoded.error);
  }

  const reset = await resetUserPassword(
    c.env.DB,
    { id: record.id, user_id: user.id },
    {
      ...decoded.data,
      password_hash: await hashPasswordAuth(decoded.data.password_auth),
      password_params_version: HASH_PARAMS_VERSION,
    },
  );
  if (!reset) {
    return apiError(c, {
      code: 'invalid_token',
      error: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }
  // API-014: the link was sent to this address.
  await confirmEmail(c, user.id, record.email);

  return c.body(null, 204);
});

export default auth;
