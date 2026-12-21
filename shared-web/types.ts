import { z } from 'zod';

export const emailFrequencySchema = z.enum(['none', 'alerts-only', 'daily', 'weekly']);
export type EmailFrequency = z.infer<typeof emailFrequencySchema>;
export const emailFrequencies = emailFrequencySchema.options;

export const hashParamsSchema = z.object({
  version: z.string(),
  algorithm: z.string(),
  memory_cost_kib: z.number(),
  time_cost: z.number(),
  parallelism: z.number(),
  salt_length: z.number(),
  hkdf_hash: z.string(),
});
export type HashParams = z.infer<typeof hashParamsSchema>;

export const loginMaterialSchema = z.object({
  password_salt: z.string().optional(),
  params: hashParamsSchema,
});
export type LoginMaterial = z.infer<typeof loginMaterialSchema>;

// API-002: one of the account's passkeys, with its own copy of the private keys (API-083).
export const passkeySchema = z.object({
  id: z.string(),
  credential_id: z.string(),
  name: z.string(),
  created_at: z.number(),
  last_used_at: z.number().nullable(),
  backed_up: z.boolean(),
  encrypted_priv_key: z.string(),
  encrypted_xwing_priv_key: z.string().optional(),
});
export type Passkey = z.infer<typeof passkeySchema>;

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  email_verified: z.boolean(),
  email_bounced_at: z.number().nullable(),
  // API-077: when the account was created, which times the reminder to confirm the email.
  created_at: z.number(),
  settings: z.object({
    email_frequency: emailFrequencySchema,
    timezone: z.string(),
  }),
  name: z.string().optional(),
  pub_key: z.string().optional(),
  encrypted_priv_key: z.string().optional(),
  // The X-Wing key pair, absent for an account with none (API-002).
  xwing_pub_key: z.string().optional(),
  encrypted_xwing_priv_key: z.string().optional(),
  // CORE-029: the domain the user blocks in their DNS filter, checked by all their devices.
  dns_filter_domain: z.string().nullable(),
  // Keys of the flags enabled for this user (API-061). A key not listed is off.
  feature_flags: z.array(z.string()),
  // False for an account made with a passkey that has no password yet (API-002, API-083).
  has_password: z.boolean(),
  passkeys: z.array(passkeySchema),
});
export type User = z.infer<typeof userSchema>;

export const deviceSchema = z.object({
  id: z.string(),
  owner: z.string(),
  name: z.string(),
  platform: z.string(),
  // API-029: the end_time of the device's latest batch, or null when it has none.
  last_batch_at: z.number().nullable(),
  status: z.enum(['online', 'offline', 'logged_out']),
  // CORE-029: true turns the DNS filter check off for this device only.
  dns_filter_disabled: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

export const batchSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  device_id: z.string(),
  start_time: z.number(),
  end_time: z.number(),
  version: z.string(),
  url: z.string(),
  encrypted_key: z.string(),
  created_at: z.number(),
});
export type Batch = z.infer<typeof batchSchema>;

export const dataLogSchema = z.object({
  id: z.string(),
  device_id: z.string(),
  ts: z.number(),
  type: z.string(),
  data: z.record(z.string(), z.unknown()),
  created_at: z.number(),
  risk: z.number().optional(),
});
export type DataLog = z.infer<typeof dataLogSchema>;

const partnerUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().optional(),
});

export const partnerInfoSchema = z.object({
  id: z.string(),
  user: partnerUserSchema.extend({ id: z.string().optional() }),
  // 'invite_failed' is a pending invite whose email bounced (api/SPEC.md API-056).
  status: z.enum(['pending', 'accepted', 'invite_failed']),
  created_at: z.number().optional(),
  accepted_at: z.number().optional(),
});
export type PartnerInfo = z.infer<typeof partnerInfoSchema>;

export const watchingPartnerSchema = partnerInfoSchema;
export type WatchingPartner = PartnerInfo;

export const watcherPartnerSchema = partnerInfoSchema;
export type WatcherPartner = PartnerInfo;

export const partnerRelationshipsSchema = z.object({
  watching: z.array(watchingPartnerSchema),
  watchers: z.array(watcherPartnerSchema),
});
export type PartnerRelationships = z.infer<typeof partnerRelationshipsSchema>;

export const dataPageSchema = z.object({
  batches: z.array(batchSchema),
  user: userSchema,
  watching: z.array(partnerInfoSchema),
  watchers: z.array(partnerInfoSchema),
});
export type DataPage = z.infer<typeof dataPageSchema>;

export const partnerInviteValidationSchema = z.object({
  ok: z.boolean(),
  partnership_id: z.string(),
  owner: partnerUserSchema,
});
export type PartnerInviteValidation = z.infer<typeof partnerInviteValidationSchema>;

export const passwordResetValidationSchema = z.object({
  ok: z.boolean(),
  email: z.string(),
});
export type PasswordResetValidation = z.infer<typeof passwordResetValidationSchema>;

export const signupValidationSchema = z.object({
  email: z.string(),
});
export type SignupValidation = z.infer<typeof signupValidationSchema>;

// ── Request schemas ──────────────────────────────────────────────────────────

// The JSON forms of WebAuthn responses (API-002). Their contents are checked by the
// WebAuthn library on the server, so these check only their outline.
const base64url = z.string().regex(/^[A-Za-z0-9_-]*$/);
export const registrationCredentialSchema = z.object({
  id: base64url.min(1),
  rawId: base64url.min(1),
  type: z.literal('public-key'),
  response: z.looseObject({
    clientDataJSON: base64url.min(1),
    attestationObject: base64url.min(1),
    transports: z.array(z.string()).optional(),
  }),
  clientExtensionResults: z.looseObject({}),
  authenticatorAttachment: z.string().optional(),
});
export type RegistrationCredential = z.infer<typeof registrationCredentialSchema>;

export const authenticationCredentialSchema = z.object({
  id: base64url.min(1),
  rawId: base64url.min(1),
  type: z.literal('public-key'),
  response: z.looseObject({
    clientDataJSON: base64url.min(1),
    authenticatorData: base64url.min(1),
    signature: base64url.min(1),
    userHandle: base64url.optional(),
  }),
  clientExtensionResults: z.looseObject({}),
  authenticatorAttachment: z.string().optional(),
});
export type AuthenticationCredential = z.infer<typeof authenticationCredentialSchema>;

/** API-050, API-085: a passkey answering a `reauth` challenge. */
export const passkeyCheckSchema = z.object({ credential: authenticationCredentialSchema });

const passkeyNameSchema = z.string().max(100);

const signupFields = z.object({
  // API-010: either these four, or `passkey`.
  password_auth: z.base64().optional(),
  password_salt: z.base64().optional(),
  encrypted_priv_key: z.base64().optional(),
  encrypted_xwing_priv_key: z.base64().optional(),
  passkey: z
    .object({
      credential: registrationCredentialSchema,
      name: passkeyNameSchema.optional(),
      encrypted_priv_key: z.base64(),
      encrypted_xwing_priv_key: z.base64(),
    })
    .optional(),
  pub_key: z.base64(),
  xwing_pub_key: z.base64(),
  name: z.string().min(1).optional(),
  newsletter_opt_in: z.boolean().optional(),
  timezone: z.string().optional(),
});

export const signupSchema = z.union([
  // A signup link emailed by an earlier version (API-010).
  signupFields.extend({ verification_token: z.string().min(1) }),
  signupFields.extend({
    email: z.email(),
    // Missing is answered as a failed check rather than a malformed request (API-010).
    turnstile_token: z.string().optional(),
    partner_invite_token: z.string().optional(),
  }),
]);
export type SignupPayload = z.infer<typeof signupSchema>;

export const signupValidateSchema = z.object({ token: z.string().min(1) });

export const loginMaterialQuerySchema = z.object({ email: z.email().optional() });

export const loginSchema = z.object({
  // API-016: either `email` and `password_auth`, or `passkey`.
  email: z.email().optional(),
  password_auth: z.base64().optional(),
  passkey: z.object({ credential: authenticationCredentialSchema }).optional(),
  timezone: z.string().optional(),
  // A new X-Wing key pair, kept only for an account that has none (API-016).
  xwing_pub_key: z.base64().optional(),
  encrypted_xwing_priv_key: z.base64().optional(),
});
export type LoginPayload = z.infer<typeof loginSchema>;

export const verifyEmailSchema = z.object({ token: z.string().min(1) });

export const passwordResetRequestSchema = z.object({ email: z.email() });

export const passwordResetValidateSchema = z.object({ token: z.string().min(1) });

export const passwordResetSchema = z.object({
  token: z.string().min(1),
  password_auth: z.base64(),
  password_salt: z.base64(),
  pub_key: z.base64(),
  encrypted_priv_key: z.base64(),
  xwing_pub_key: z.base64(),
  encrypted_xwing_priv_key: z.base64(),
});
export type PasswordResetPayload = z.infer<typeof passwordResetSchema>;

// Whether `timezone` is an IANA time zone name this runtime knows, which is
// what the digest schedule needs to work out a user's 06:00 (api/SPEC.md
// API-010, API-016, API-020).
export function isValidTimezone(timezone: string | undefined): timezone is string {
  if (!timezone) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

// CORE-029: the domains a DNS filter check tries first, to tell a broken network from a filter.
export const DNS_FILTER_CONTROL_DOMAINS = [
  'virtueinitiative.org',
  'apple.com',
  'microsoft.com',
  'google.com',
  'one.one.one.one',
] as const;

// A plain DNS name such as `example.net`: lowercase labels, at least one dot, no scheme or port.
// API-020: never a control domain or a subdomain of one, since no filter is meant to block them.
export const dnsFilterDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, {
    message: 'Enter a domain such as example.net',
  })
  .refine(
    (domain) =>
      !DNS_FILTER_CONTROL_DOMAINS.some(
        (control) => domain === control || domain.endsWith(`.${control}`),
      ),
    {
      message:
        'Virtue uses this domain to check your network. Use another domain, such as example.net.',
    },
  );

export const updateUserSchema = z
  .object({
    email: z.email().optional(),
    // API-020: needed to change the email.
    current_password_auth: z.base64().optional(),
    passkey_check: passkeyCheckSchema.optional(),
    name: z.string().min(1).optional(),
    settings: z
      .object({
        email_frequency: emailFrequencySchema.optional(),
        timezone: z
          .string()
          .refine(isValidTimezone, { message: 'Not a valid time zone' })
          .optional(),
      })
      .optional(),
    // CORE-029: null clears the account's DNS check domain.
    dns_filter_domain: dnsFilterDomainSchema.nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'No fields to update' });
export type UpdateUserPayload = z.infer<typeof updateUserSchema>;

export const changePasswordSchema = z.object({
  // API-050: exactly one of these two.
  current_password_auth: z.base64().optional(),
  passkey_check: passkeyCheckSchema.optional(),
  password_auth: z.base64(),
  password_salt: z.base64(),
  encrypted_priv_key: z.base64(),
  encrypted_xwing_priv_key: z.base64().optional(),
});
export type ChangePasswordPayload = z.infer<typeof changePasswordSchema>;

export const deleteUserSchema = z.object({ confirm_email: z.email() });

export const passkeyPurposeSchema = z.enum(['signup', 'login', 'add', 'reauth']);
export type PasskeyPurpose = z.infer<typeof passkeyPurposeSchema>;

export const passkeyChallengeSchema = z.object({
  purpose: passkeyPurposeSchema,
  email: z.email().optional(),
  name: z.string().max(200).optional(),
});
export type PasskeyChallengePayload = z.infer<typeof passkeyChallengeSchema>;

export const addPasskeySchema = z.object({
  credential: registrationCredentialSchema,
  name: passkeyNameSchema.optional(),
  encrypted_priv_key: z.base64(),
  encrypted_xwing_priv_key: z.base64().optional(),
  // API-085: exactly one of these two.
  current_password_auth: z.base64().optional(),
  passkey_check: passkeyCheckSchema.optional(),
});
export type AddPasskeyPayload = z.infer<typeof addPasskeySchema>;

export const renamePasskeySchema = z.object({ name: z.string().trim().min(1).max(100) });

export const bugReportSchema = z.object({
  message: z.string().min(1).max(10000),
  contact_email: z.email().optional(),
  platform: z.string().min(1).max(32).optional(),
  app_version: z.string().min(1).max(32).optional(),
  platform_details: z.string().min(1).max(2000).optional(),
  page: z.url().max(2000).optional(),
});
export type BugReportPayload = z.infer<typeof bugReportSchema>;

export const createPartnerSchema = z.object({
  // API-023: compared and stored trimmed and lowercased.
  email: z.string().trim().toLowerCase().pipe(z.email()),
  replace_id: z.uuid().optional(),
});

export const inviteTokenSchema = z.object({ token: z.string().min(1) });

export const updateDeviceSchema = z
  .object({
    name: z.string().min(1).optional(),
    // CORE-029: true turns the DNS filter check off for this device only.
    dns_filter_disabled: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'No fields to update' });

// API-081: a device waiting to be signed in.
export const deviceLinkSchema = z.object({
  name: z.string(),
  platform: z.string(),
  approved: z.boolean(),
});
export type DeviceLink = z.infer<typeof deviceLinkSchema>;

// The HPKE suite a value is sealed with (BATCH-005).
export const keySuiteSchema = z.enum(['x25519', 'xwing']);
export type KeySuite = z.infer<typeof keySuiteSchema>;

export const createLockedPasswordSchema = z.object({
  label: z.string().min(1).max(100),
  // Sealed value only, capped well below anything file-sized. An X-Wing seal adds 1,136
  // bytes (1,120-byte enc + 16-byte AES-GCM tag), so 2560 base64 chars (1,920 raw bytes)
  // still allows a plaintext secret of over 720 bytes (API-043).
  wrapped_value: z.base64().max(2560),
  suite: keySuiteSchema.optional(),
});
export type CreateLockedPasswordPayload = z.infer<typeof createLockedPasswordSchema>;

// ── Additional response schemas ──────────────────────────────────────────────

export const signupResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    email_verified: z.boolean(),
    name: z.string().optional(),
  }),
});
export type SignupResponse = z.infer<typeof signupResponseSchema>;

export const emailVerifyResponseSchema = z.object({
  ok: z.boolean(),
  email: z.string(),
  purpose: z.enum(['email_change', 'email_verification']),
});
export type EmailVerifyResponse = z.infer<typeof emailVerifyResponseSchema>;

export const updateUserResponseSchema = z.object({
  ok: z.boolean(),
  email_verification_required: z.boolean().optional(),
  pending_email: z.string().optional(),
  email_bounced: z.boolean().optional(),
});
export type UpdateUserResponse = z.infer<typeof updateUserResponseSchema>;

export const createPartnerResponseSchema = z.object({
  id: z.string(),
  status: z.enum(['pending', 'invite_failed']),
});
export type CreatePartnerResponse = z.infer<typeof createPartnerResponseSchema>;

export const lockedPasswordSchema = z.object({
  id: z.string(),
  label: z.string(),
  created_at: z.number(),
  accessed_at: z.number().nullable(),
  deleted_at: z.number().nullable(),
});
export type LockedPassword = z.infer<typeof lockedPasswordSchema>;

export const createLockedPasswordResponseSchema = z.object({ id: z.string() });
export type CreateLockedPasswordResponse = z.infer<typeof createLockedPasswordResponseSchema>;

export const revealLockedPasswordResponseSchema = z.object({
  wrapped_value: z.string(),
  suite: keySuiteSchema,
  accessed_at: z.number().nullable(),
});
export type RevealLockedPasswordResponse = z.infer<typeof revealLockedPasswordResponseSchema>;

// ── Admin (api/SPEC.md API-051) ──────────────────────────────────────────────

export const analyticsMetricsSchema = z.object({
  users: z.object({
    total: z.number(),
    verified: z.number(),
    new_1d: z.number(),
    new_7d: z.number(),
    new_30d: z.number(),
  }),
  active_users: z.object({ d1: z.number(), d7: z.number(), d30: z.number() }),
  // Added later; older stored snapshots omit this and used `active_users` for uploaders.
  uploading_users: z.object({ d1: z.number(), d7: z.number(), d30: z.number() }).optional(),
  active_devices: z.object({ d1: z.number(), d7: z.number(), d30: z.number() }),
  devices: z.object({
    total: z.number(),
    owners: z.number(),
    by_platform: z.record(z.string(), z.number()),
    // Added later; older stored snapshots omit this.
    by_version: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  }),
  batches: z.object({ total: z.number(), d1: z.number(), d7: z.number() }),
  partners: z.object({
    total: z.number(),
    accepted: z.number(),
    pending: z.number(),
    watched_users: z.number(),
  }),
  locked_passwords: z.object({ total: z.number() }),
  // Added later; older stored snapshots omit this.
  newsletter: z.object({ subscribers: z.number() }).optional(),
});
export type AnalyticsMetrics = z.infer<typeof analyticsMetricsSchema>;

// Ratios are derived, never stored (API-002): average over people who have at least one.
export function perPersonAverage(total: number, people: number) {
  return people === 0 ? 0 : Math.round((total / people) * 100) / 100;
}

export const analyticsSnapshotSchema = z.object({
  day: z.string(),
  metrics: analyticsMetricsSchema,
  created_at: z.number(),
});
export type AnalyticsSnapshot = z.infer<typeof analyticsSnapshotSchema>;

export const adminQueryPresetSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string(),
});
export type AdminQueryPreset = z.infer<typeof adminQueryPresetSchema>;

export const ADMIN_QUERY_DEFAULT_LIMIT = 100;
export const ADMIN_QUERY_MAX_LIMIT = 500;
const adminQueryLimitSchema = z.number().int().min(1).max(ADMIN_QUERY_MAX_LIMIT).optional();
export const adminQuerySchema = z.union([
  z.object({ preset: z.string().min(1), limit: adminQueryLimitSchema }),
  z.object({
    sql: z.string().min(1).max(20_000),
    limit: adminQueryLimitSchema,
    // Run even if the plan shows a full scan of a large table (API-055).
    allow_scan: z.boolean().optional(),
  }),
]);
export type AdminQueryPayload = z.infer<typeof adminQuerySchema>;

export const adminQueryResultSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
  rows_read: z.number(),
});
export type AdminQueryResult = z.infer<typeof adminQueryResultSchema>;

// `details` of the HTTP 400 returned when a raw query would fully scan a large table.
export const adminQueryScanDetailsSchema = z.object({
  code: z.literal('full_scan'),
  tables: z.array(z.string()),
  plan: z.array(z.string()),
});
export type AdminQueryScanDetails = z.infer<typeof adminQueryScanDetailsSchema>;

// ── Feature flags (api/SPEC.md API-061) ──────────────────────────────────────

export const featureFlagKeySchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

export const featureFlagSchema = z.object({
  key: z.string(),
  rollout_percent: z.number(),
  description: z.string().nullable(),
  overrides: z.array(z.object({ user_id: z.string(), email: z.string(), enabled: z.boolean() })),
  created_at: z.number(),
  updated_at: z.number(),
});
export type FeatureFlag = z.infer<typeof featureFlagSchema>;

export const upsertFeatureFlagSchema = z.object({
  rollout_percent: z.number().int().min(0).max(100),
  description: z.string().max(500).nullable().optional(),
});
export type UpsertFeatureFlagPayload = z.infer<typeof upsertFeatureFlagSchema>;

export const setFeatureFlagOverrideSchema = z.object({
  email: z.string().min(1),
  enabled: z.boolean().nullable(),
});
export type SetFeatureFlagOverridePayload = z.infer<typeof setFeatureFlagOverrideSchema>;

// ── Announcements (api/SPEC.md API-068) ──────────────────────────────────────

export const announcementLevelSchema = z.enum(['info', 'warning', 'urgent']);
export type AnnouncementLevel = z.infer<typeof announcementLevelSchema>;

export const announcementPlatforms = ['linux', 'macos', 'windows', 'android', 'ios'] as const;
export type AnnouncementPlatform = (typeof announcementPlatforms)[number];

export const announcementSchema = z.object({
  id: z.string(),
  message: z.string(),
  url: z.string().nullable(),
  level: announcementLevelSchema,
  platforms: z.array(z.string()).nullable(),
  below_version: z.string().nullable(),
  created_at: z.number(),
});
export type Announcement = z.infer<typeof announcementSchema>;

// What a device is sent in DeviceSettings.announcement.
export type DeviceAnnouncement = Pick<Announcement, 'message' | 'url' | 'level'>;

export const ANNOUNCEMENT_MESSAGE_MAX_LENGTH = 280;

export const createAnnouncementSchema = z.object({
  message: z.string().trim().min(1).max(ANNOUNCEMENT_MESSAGE_MAX_LENGTH),
  url: z
    .url({ protocol: /^https$/ })
    .nullable()
    .optional(),
  level: announcementLevelSchema,
  platforms: z.array(z.enum(announcementPlatforms)).min(1).nullable().optional(),
  below_version: z
    .string()
    .regex(/^\d+(\.\d+)*$/)
    .nullable()
    .optional(),
});
export type CreateAnnouncementPayload = z.infer<typeof createAnnouncementSchema>;
