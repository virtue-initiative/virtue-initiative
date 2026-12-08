import { Context, Hono } from 'hono';
import { getCookie, deleteCookie, setCookie } from 'hono/cookie';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { authenticateWebSession } from '../middleware/auth';
import { rateLimitByDevice, rateLimitByIp } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  addXWingKeyIfMissing,
  changeUserPassword,
  createEmailToken,
  createSessionRecord,
  createUser,
  deleteEmailBouncesByEmail,
  deleteUserById,
  deleteSessionByRefreshTokenHash,
  findEmailTokenByHash,
  findPermanentEmailBounce,
  findUserByEmail,
  findUserById,
  updateUser,
  consumeEmailToken,
} from '../lib/db';
import {
  renderAccountExistsTemplate,
  renderEmailInUseTemplate,
  renderEmailVerificationTemplate,
  renderPasswordChangedTemplate,
  renderPasswordResetTemplate,
} from '../lib/email/templates';
import { notifyWatchersAboutDnsFilterCheck } from '../lib/dns-filter-alerts';
import { servesHttps } from '../lib/dns-filter-domain';
import { sendEmail } from '../lib/email';
import { decodeBase64, encodeBase64 } from '../lib/encoding';
import { EMAIL_VERIFICATION_TTL_MS, PASSWORD_RESET_TTL_MS } from '../lib/email-domain';
import { issueEmailToken } from '../lib/email-tokens';
import { sendVerificationEmail, unverifiedLoginResponse } from '../lib/email-verification';
import { enabledFeatureFlags } from '../lib/feature-flags';
import { serializeUser } from '../lib/serializers';
import {
  signupRequestSchema,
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
  hashPasswordAuth,
  madeUpPasswordSalt,
  verifyPasswordAuth,
} from '../lib/password';
import { assertTokenPurpose, generateOpaqueToken, hashOpaqueToken } from '../lib/tokens';
import { Env, Variables } from '../types/bindings';
import { verifyUserCredentials } from '../lib/credentials';
import {
  addConfirmedNewsletterSignup,
  fillNewsletterLocation,
  requestLocation,
} from '../lib/newsletter';
import { verifyTurnstile } from '../lib/turnstile';
import { apiError, type ErrorContext, internalError, invalidRequest } from '../lib/errors';

function accountNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'account_not_found',
    message: 'User account not found. Log in again.',
    status: 404,
  });
}

const auth = new Hono<{ Bindings: Env; Variables: Variables }>();
const REFRESH_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;
// API-056: shown when an email was not sent because the address has a permanent bounce.
const EMAIL_BOUNCED_ERROR =
  'Email to this address bounced, so we did not send another one. Use a different email address.';

function buildHashParamsResponse() {
  return {
    version: CURRENT_HASH_PARAMS.version,
    algorithm: CURRENT_HASH_PARAMS.algorithm,
    memory_cost_kib: CURRENT_HASH_PARAMS.memory_cost_kib,
    time_cost: CURRENT_HASH_PARAMS.time_cost,
    parallelism: CURRENT_HASH_PARAMS.parallelism,
    salt_length: CURRENT_HASH_PARAMS.salt_length,
    hkdf_hash: CURRENT_HASH_PARAMS.hkdf_hash,
  };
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

// BATCH-005: the size of each suite's public key.
const xwingPubKey = base64Bytes(1216, 'xwing_pub_key');
const encryptedXWingPrivKey = base64NonEmpty('encrypted_xwing_priv_key');

const keyMaterialSchema = z.object({
  password_auth: base64Bytes(32, 'password_auth'),
  password_salt: base64Bytes(CURRENT_HASH_PARAMS.salt_length, 'password_salt'),
  pub_key: base64Bytes(32, 'pub_key'),
  encrypted_priv_key: base64NonEmpty('encrypted_priv_key'),
  xwing_pub_key: xwingPubKey,
  encrypted_xwing_priv_key: encryptedXWingPrivKey,
});

const loginKeyMaterialSchema = z.object({
  xwing_pub_key: xwingPubKey.optional(),
  encrypted_xwing_priv_key: encryptedXWingPrivKey.optional(),
});

const changePasswordMaterialSchema = z.object({
  current_password_auth: base64Bytes(32, 'current_password_auth'),
  password_auth: base64Bytes(32, 'password_auth'),
  password_salt: base64Bytes(CURRENT_HASH_PARAMS.salt_length, 'password_salt'),
  encrypted_priv_key: base64NonEmpty('encrypted_priv_key'),
  encrypted_xwing_priv_key: encryptedXWingPrivKey.optional(),
});

async function createSession(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  userId: string,
): Promise<string> {
  const refreshToken = generateOpaqueToken('web_session');
  const now = Date.now();

  await createSessionRecord(c.env.DB, {
    session_type: 'web',
    user_id: userId,
    refresh_token_hash: hashOpaqueToken(refreshToken),
    expires_at: now + REFRESH_TOKEN_TTL_SECONDS * 1000,
    created_at: now,
  });

  setCookie(c, 'refresh_token', refreshToken, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: true,
    path: '/',
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  });

  return refreshToken;
}

async function sendSignupConfirmationEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  recipient: { email: string; name?: string | null },
  { id: tokenId, token }: { id: string; token: string },
  options?: { to?: string },
) {
  const params = new URLSearchParams({ signup_token: token });
  if (options?.to) {
    params.set('to', options.to);
  }
  const verifyUrl = `${c.env.APP_URL}/signup?${params.toString()}`;
  const email = renderEmailVerificationTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: recipient.name,
    verifyUrl,
  });

  await sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'email_verification',
    recipient: recipient.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    email_token_id: tokenId,
    metadata: { purpose: 'signup', verifyUrl },
  });
}

async function sendAccountExistsEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
) {
  const loginUrl = `${c.env.APP_URL}/login`;
  const forgotPasswordUrl = `${c.env.APP_URL}/forgot-password`;
  const email = renderAccountExistsTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    loginUrl,
    forgotPasswordUrl,
  });

  await sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'account_exists_notice',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    metadata: { purpose: 'account_exists', loginUrl, forgotPasswordUrl },
  });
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

  await sendEmail({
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
  const { id: tokenId, token } = await issueEmailToken(
    c.env.DB,
    user,
    'password_reset',
    PASSWORD_RESET_TTL_MS,
  );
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

async function getValidTokenRecord(
  db: D1Database,
  rawToken: string,
  purpose: 'email_change' | 'email_verification' | 'password_reset' | 'signup',
) {
  try {
    assertTokenPurpose(rawToken, purpose);
  } catch {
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

auth.post('/signup-request', validateZ('json', signupRequestSchema), async (c) => {
  const { email, to, turnstile_token } = c.req.valid('json');
  const normalizedEmail = email.trim().toLowerCase();

  // API-009: checked first, before any email can be sent.
  if (
    !(await verifyTurnstile(
      c.env.TURNSTILE_SECRET_KEY,
      turnstile_token,
      c.req.header('CF-Connecting-IP'),
    ))
  ) {
    return apiError(c, {
      code: 'turnstile_failed',
      message: 'We could not verify that you are human. Reload the page and try again.',
      status: 403,
    });
  }

  // API-009: checked before the account lookup so the answer is the same
  // whether or not the address has an account.
  if (await findPermanentEmailBounce(c.env.DB, normalizedEmail)) {
    return apiError(c, {
      code: 'email_bounced',
      message: EMAIL_BOUNCED_ERROR,
      status: 422,
    });
  }

  const existingUser = await findUserByEmail(c.env.DB, normalizedEmail);

  if (existingUser) {
    await sendAccountExistsEmail(c, existingUser);
    return c.body(null, 204);
  }

  const token = generateOpaqueToken('signup');
  const tokenId = uuidv4();
  const now = Date.now();

  await createEmailToken(c.env.DB, {
    id: tokenId,
    user_id: null,
    email: normalizedEmail,
    purpose: 'signup',
    token_hash: hashOpaqueToken(token),
    expires_at: now + EMAIL_VERIFICATION_TTL_MS,
    created_at: now,
  });

  await sendSignupConfirmationEmail(
    c,
    { email: normalizedEmail },
    { id: tokenId, token },
    { to: to ?? undefined },
  );

  return c.body(null, 204);
});

auth.post('/signup/validate', validateZ('json', signupValidateSchema), async (c) => {
  const { token } = c.req.valid('json');
  const record = await getValidTokenRecord(c.env.DB, token, 'signup');

  if (!record) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      status: 400,
    });
  }

  const existingUser = await findUserByEmail(c.env.DB, record.email);
  if (existingUser) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      status: 400,
    });
  }

  return c.json({ email: record.email });
});

auth.post('/signup', validateZ('json', signupSchema), async (c) => {
  const {
    verification_token,
    password_auth,
    password_salt,
    pub_key,
    encrypted_priv_key,
    xwing_pub_key,
    encrypted_xwing_priv_key,
    name,
    newsletter_opt_in,
    timezone,
  } = c.req.valid('json');

  const record = await getValidTokenRecord(c.env.DB, verification_token, 'signup');
  if (!record) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      status: 400,
    });
  }

  const normalizedEmail = record.email;
  const existingUser = await findUserByEmail(c.env.DB, normalizedEmail);

  if (existingUser) {
    // Someone else already claimed this email between /signup-request and now.
    // /signup-request already notified the account owner, so just burn the
    // token and report the same generic failure — no fresh leak here.
    await consumeEmailToken(c.env.DB, record, Date.now());
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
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

  const userId = uuidv4();
  const passwordHash = await hashPasswordAuth(decoded.data.password_auth);

  await createUser(c.env.DB, {
    id: userId,
    email: normalizedEmail,
    passwordHash,
    passwordSalt: decoded.data.password_salt,
    passwordParamsVersion: HASH_PARAMS_VERSION,
    pub_key: decoded.data.pub_key,
    encrypted_priv_key: decoded.data.encrypted_priv_key,
    xwing_pub_key: decoded.data.xwing_pub_key,
    encrypted_xwing_priv_key: decoded.data.encrypted_xwing_priv_key,
    name,
    email_verified: true,
    timezone: isValidTimezone(timezone) ? timezone : undefined,
  });

  await consumeEmailToken(c.env.DB, record, Date.now());
  await deleteEmailBouncesByEmail(c.env.DB, normalizedEmail);

  await createSession(c, userId);

  if (newsletter_opt_in === true) {
    await addConfirmedNewsletterSignup(c.env, normalizedEmail, requestLocation(c.req.raw));
  }

  return c.json<SignupResponse>(
    {
      user: {
        id: userId,
        email: normalizedEmail,
        email_verified: true,
        ...(name ? { name } : {}),
      },
    },
    200,
  );
});

auth.post('/login', validateZ('json', loginSchema), async (c) => {
  const { email, password_auth, timezone } = c.req.valid('json');
  const keys = loginKeyMaterialSchema.safeParse(c.req.valid('json'));
  if (!keys.success) {
    return invalidRequest(c, keys.error);
  }
  const result = await verifyUserCredentials(c.env.DB, email, password_auth);

  if (result.status === 'invalid') {
    return apiError(c, {
      code: 'invalid_credentials',
      message: 'Wrong email or password.',
      status: 401,
    });
  }

  if (result.status === 'unverified') {
    return unverifiedLoginResponse(c, result.user);
  }

  const { user } = result;

  // API-016: an unknown timezone is ignored rather than failing the login.
  if (isValidTimezone(timezone)) {
    await updateUser(c.env.DB, user.id, { settings: { timezone } });
  }

  // API-016: gives an account from before X-Wing its key, now that the password is proven.
  const { xwing_pub_key, encrypted_xwing_priv_key } = keys.data;
  if (xwing_pub_key && encrypted_xwing_priv_key) {
    await addXWingKeyIfMissing(c.env.DB, user.id, user.password_hash, {
      xwing_pub_key,
      encrypted_xwing_priv_key,
    });
  }

  await fillNewsletterLocation(c.env, user.email, requestLocation(c.req.raw));

  await createSession(c, user.id);
  return c.body(null, 204);
});

auth.post('/logout', async (c) => {
  const authHeader = c.req.header('Authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
  let deleteFailed = false;
  for (const refreshToken of [getCookie(c, 'refresh_token'), bearerToken]) {
    if (!refreshToken) continue;
    try {
      assertTokenPurpose(refreshToken, 'web_session');
    } catch {
      // Malformed or foreign-purpose token — nothing to delete.
      continue;
    }
    try {
      await deleteSessionByRefreshTokenHash(c.env.DB, hashOpaqueToken(refreshToken), 'web');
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

  return c.json(
    serializeUser(user, await enabledFeatureFlags(c.env.DB, user.id, user.feature_flags)),
  );
});

auth.patch('/user', authenticateWebSession(), validateZ('json', updateUserSchema), async (c) => {
  const userId = c.get('sub');
  // API-020: key material is deliberately not accepted here; see POST /user/password.
  const { email, name, settings, dns_filter_domain } = c.req.valid('json');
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
      message: `Virtue could not open https://${dns_filter_domain}. Use a domain with a working website, such as example.net.`,
      status: 400,
    });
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

  const emailChanged = Boolean(normalizedEmail && normalizedEmail !== user.email);
  let emailBounced = false;
  if (emailChanged) {
    const existingUser = await findUserByEmail(c.env.DB, normalizedEmail!);
    if (existingUser && existingUser.id !== userId) {
      // Don't issue a real verification token — just let the actual owner
      // know, and tell the requester the same thing a successful request
      // would say (mirrors POST /password-reset's generic 204 pattern).
      await sendEmailInUseNotice(c, existingUser);
    } else {
      const verificationToken = await issueEmailToken(
        c.env.DB,
        { id: userId, email: normalizedEmail! },
        'email_change',
        EMAIL_VERIFICATION_TTL_MS,
      );
      const sent = await sendVerificationEmail(
        c,
        {
          id: userId,
          email: normalizedEmail!,
          name: name ?? user.name,
        },
        verificationToken,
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
});

// API-050: change the password while keeping the user's key pair, so batches
// wrapped for the existing pub_key stay readable.
auth.post(
  '/user/password',
  authenticateWebSession(),
  rateLimitByDevice(),
  validateZ('json', changePasswordSchema),
  async (c) => {
    const userId = c.get('sub');
    const decoded = changePasswordMaterialSchema.safeParse(c.req.valid('json'));
    if (!decoded.success) {
      return invalidRequest(c, decoded.error);
    }

    const sessionUser = await findUserById(c.env.DB, userId);
    const user = sessionUser && (await findUserByEmail(c.env.DB, sessionUser.email));
    if (!user) {
      return accountNotFound(c);
    }

    if (!(await verifyPasswordAuth(decoded.data.current_password_auth, user.password_hash))) {
      return apiError(c, {
        code: 'incorrect_password',
        message: 'Current password is incorrect. Check it and try again.',
        status: 403,
      });
    }

    // API-050: without it, that private key would stay under the old password and be lost.
    if (user.xwing_pub_key && !decoded.data.encrypted_xwing_priv_key) {
      return apiError(c, {
        code: 'stale_key_material',
        message: 'Reload this page, then change your password again.',
        status: 400,
      });
    }

    const changed = await changeUserPassword(c.env.DB, userId, {
      expected_password_hash: user.password_hash,
      password_hash: await hashPasswordAuth(decoded.data.password_auth),
      password_salt: decoded.data.password_salt,
      password_params_version: HASH_PARAMS_VERSION,
      encrypted_priv_key: decoded.data.encrypted_priv_key,
      encrypted_xwing_priv_key: user.xwing_pub_key ? decoded.data.encrypted_xwing_priv_key! : null,
      keep_refresh_token_hash: c.get('sessionTokenHash'),
    });
    if (!changed) {
      // Another request changed the password between our check and the update.
      return apiError(c, {
        code: 'incorrect_password',
        message: 'Current password is incorrect. Check it and try again.',
        status: 403,
      });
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
      message: 'Confirmation email does not match your account email. Type it again.',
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

  let purpose: 'email_change' | 'email_verification';
  try {
    assertTokenPurpose(token, 'email_change');
    purpose = 'email_change';
  } catch {
    purpose = 'email_verification';
  }

  const record = await getValidTokenRecord(c.env.DB, token, purpose);

  if (!record || !record.user_id) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const userId = record.user_id;

  if (purpose === 'email_change') {
    const existingUser = await findUserByEmail(c.env.DB, record.email);
    if (existingUser && existingUser.id !== userId) {
      await consumeEmailToken(c.env.DB, record, Date.now());
      await sendEmailInUseNotice(c, existingUser);
      return apiError(c, {
        code: 'invalid_token',
        message: 'Invalid or expired token. Request a new one and try again.',
        status: 400,
      });
    }

    await updateUser(c.env.DB, userId, {
      email: record.email,
      email_verified: true,
      email_bounced_at: null,
    });
  } else {
    await updateUser(c.env.DB, userId, {
      email_verified: true,
      email_bounced_at: null,
    });
  }

  await consumeEmailToken(c.env.DB, record, Date.now());
  // API-056: following the link proves the address receives mail.
  await deleteEmailBouncesByEmail(c.env.DB, record.email);

  await createSession(c, userId);

  return c.json<EmailVerifyResponse>({
    ok: true,
    email: record.email,
    purpose,
  });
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
      message: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const user = await findUserById(c.env.DB, record.user_id);
  if (!user) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired token. Request a new one and try again.',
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
      message: 'Invalid or expired token. Request a new one and try again.',
      status: 400,
    });
  }

  const user = await findUserById(c.env.DB, record.user_id);
  if (!user) {
    return apiError(c, {
      code: 'invalid_token',
      message: 'Invalid or expired token. Request a new one and try again.',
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

  await updateUser(c.env.DB, record.user_id, {
    password_hash: await hashPasswordAuth(decoded.data.password_auth),
    password_salt: decoded.data.password_salt,
    password_params_version: HASH_PARAMS_VERSION,
    pub_key: decoded.data.pub_key,
    encrypted_priv_key: decoded.data.encrypted_priv_key,
    xwing_pub_key: decoded.data.xwing_pub_key,
    encrypted_xwing_priv_key: decoded.data.encrypted_xwing_priv_key,
  });
  await consumeEmailToken(c.env.DB, record, Date.now());

  return c.body(null, 204);
});

export default auth;
