import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import {
  TEST_ANALYTICS_SNAPSHOT,
  TEST_FEATURE_FLAG,
  TEST_ANNOUNCEMENT,
  TEST_DEVICES,
  TEST_LOCKED_PASSWORD,
  TEST_USER,
  TEST_WATCHER,
  TEST_WATCHING,
} from './fixtures';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

const MOCK_HASH_PARAMS = {
  version: 'argon2id-v1',
  algorithm: 'argon2id',
  salt_length: 16,
  memory_cost_kib: 65536,
  time_cost: 3,
  parallelism: 1,
  hkdf_hash: 'sha256',
};

export const handlers = [
  // ── Login material (also serves current hash params when `email` is omitted) ──
  http.get(`${BASE}/user/login-material`, ({ request }) => {
    const url = new URL(request.url);
    if (!url.searchParams.has('email')) {
      return HttpResponse.json({ params: MOCK_HASH_PARAMS });
    }
    return HttpResponse.json({
      password_salt: btoa('testsalt12345678'),
      params: MOCK_HASH_PARAMS,
    });
  }),

  // ── Login ──────────────────────────────────────────────────────────────
  http.post(`${BASE}/login`, () => new HttpResponse(null, { status: 204 })),

  // ── Signup ─────────────────────────────────────────────────────────────
  http.post(`${BASE}/signup`, () =>
    HttpResponse.json({
      user: { id: 'test-user-id', email: 'test@example.com', email_verified: true },
    }),
  ),
  http.post(`${BASE}/signup/validate`, () => HttpResponse.json({ email: 'test@example.com' })),

  // ── Logout ─────────────────────────────────────────────────────────────
  http.post(`${BASE}/logout`, () => new HttpResponse(null, { status: 204 })),

  // ── Password reset ─────────────────────────────────────────────────────
  http.post(`${BASE}/password-reset`, () => new HttpResponse(null, { status: 204 })),
  http.post(`${BASE}/password-reset/validate`, () =>
    HttpResponse.json({ email: 'test@example.com' }),
  ),
  http.post(`${BASE}/password-reset/finalize`, () => new HttpResponse(null, { status: 204 })),

  // ── User ───────────────────────────────────────────────────────────────
  http.get(`${BASE}/user`, () => HttpResponse.json(TEST_USER)),
  http.patch(`${BASE}/user`, () => HttpResponse.json({ email_verification_required: false })),
  http.delete(`${BASE}/user`, () => new HttpResponse(null, { status: 204 })),

  // ── Email verify ───────────────────────────────────────────────────────
  http.post(`${BASE}/email-verification/send`, () => new HttpResponse(null, { status: 204 })),

  // ── Device links ───────────────────────────────────────────────────────
  http.get(`${BASE}/device/link/:code`, () =>
    HttpResponse.json({ name: 'Desk', platform: 'linux', approved: false }),
  ),
  http.post(`${BASE}/device/link/:code/approve`, () => new HttpResponse(null, { status: 204 })),

  // ── Devices ────────────────────────────────────────────────────────────
  http.get(`${BASE}/device`, () => HttpResponse.json(TEST_DEVICES)),
  http.patch(`${BASE}/device/:id`, () => new HttpResponse(null, { status: 204 })),
  http.delete(`${BASE}/device/:id`, () => new HttpResponse(null, { status: 204 })),

  // ── Partners ───────────────────────────────────────────────────────────
  http.get(`${BASE}/partner`, () =>
    HttpResponse.json({ watchers: [TEST_WATCHER], watching: [TEST_WATCHING] }),
  ),
  http.post(`${BASE}/partner`, () =>
    HttpResponse.json({ id: 'new-watching-1', status: 'pending' }),
  ),
  http.post(`${BASE}/partner/validate`, () =>
    HttpResponse.json({ owner: { id: 'some-user', name: 'Some User', email: 'some@example.com' } }),
  ),
  http.post(`${BASE}/partner/accept`, () => HttpResponse.json({ id: 'new-partner-1' })),
  http.delete(`${BASE}/partner/:id`, () => new HttpResponse(null, { status: 204 })),

  // ── Locked passwords ───────────────────────────────────────────────────
  // ── Admin ──────────────────────────────────────────────────────────────
  http.get(`${BASE}/admin/analytics`, () => HttpResponse.json([TEST_ANALYTICS_SNAPSHOT])),
  http.post(`${BASE}/admin/analytics/refresh`, () =>
    HttpResponse.json({ ...TEST_ANALYTICS_SNAPSHOT, created_at: Date.now() }),
  ),
  http.get(`${BASE}/admin/query/presets`, () =>
    HttpResponse.json([
      {
        name: 'recent_signups',
        label: 'Recent signups',
        description: 'The 50 newest accounts.',
      },
    ]),
  ),
  http.post(`${BASE}/admin/query`, () =>
    HttpResponse.json({
      columns: ['email', 'created_at'],
      rows: [['test@example.com', 1_700_000_000_000]],
      truncated: false,
      rows_read: 1,
    }),
  ),
  http.get(`${BASE}/admin/flags`, () => HttpResponse.json([TEST_FEATURE_FLAG])),
  http.put(`${BASE}/admin/flags/:key`, async ({ params, request }) => {
    const body = (await request.json()) as { rollout_percent: number; description?: string };
    return HttpResponse.json({
      ...TEST_FEATURE_FLAG,
      key: params.key,
      rollout_percent: body.rollout_percent,
      description: body.description ?? null,
      overrides: [],
    });
  }),
  http.delete(`${BASE}/admin/flags/:key`, () => new HttpResponse(null, { status: 204 })),
  http.put(`${BASE}/admin/flags/:key/users`, () => HttpResponse.json(TEST_FEATURE_FLAG)),
  http.get(`${BASE}/admin/announcements`, () => HttpResponse.json([TEST_ANNOUNCEMENT])),
  http.post(`${BASE}/admin/announcements`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      ...TEST_ANNOUNCEMENT,
      ...body,
      id: '00000000-0000-4000-8000-00000000a002',
    });
  }),
  http.put(`${BASE}/admin/announcements/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      ...TEST_ANNOUNCEMENT,
      ...body,
      id: params.id,
    });
  }),
  http.delete(`${BASE}/admin/announcements/:id`, () => new HttpResponse(null, { status: 204 })),

  http.get(`${BASE}/locked-password`, () => HttpResponse.json([TEST_LOCKED_PASSWORD])),
  http.post(`${BASE}/locked-password`, () => HttpResponse.json({ id: 'new-password-1' })),
  http.post(`${BASE}/locked-password/:id/reveal`, () =>
    HttpResponse.json({ wrapped_value: btoa('wrapped'), accessed_at: Date.now() }),
  ),
  http.delete(`${BASE}/locked-password/:id`, () => new HttpResponse(null, { status: 204 })),
  http.post(`${BASE}/locked-password/:id/restore`, () => new HttpResponse(null, { status: 204 })),
  http.delete(
    `${BASE}/locked-password/:id/permanent`,
    () => new HttpResponse(null, { status: 204 }),
  ),

  // ── Have I Been Pwned range search (third-party, called from the browser) ──
  http.get('https://api.pwnedpasswords.com/range/:prefix', () =>
    HttpResponse.text(
      '0000000000000000000000000000000000A:3\n0000000000000000000000000000000000B:0',
    ),
  ),

  // ── Data ───────────────────────────────────────────────────────────────
  http.get(`${BASE}/data`, () =>
    HttpResponse.json({ batches: [], user: TEST_USER, watching: [], watchers: [] }),
  ),
];
