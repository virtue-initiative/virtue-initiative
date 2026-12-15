import { screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import {
  TEST_ANALYTICS_SNAPSHOT,
  TEST_ANNOUNCEMENT,
  TEST_FEATURE_FLAG,
} from '../../mocks/fixtures';
import { renderWithClient } from '../../test-utils';
import { Admin } from './index';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

describe('Admin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders the 404 page when the API answers 403 (WEB-026)', async () => {
    server.use(
      http.get(`${BASE}/admin/analytics`, () =>
        HttpResponse.json({ error: 'Forbidden' }, { status: 403 }),
      ),
      http.get(`${BASE}/admin/query/presets`, () =>
        HttpResponse.json({ error: 'Forbidden' }, { status: 403 }),
      ),
    );

    renderWithClient(<Admin />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { name: /^admin$/i })).not.toBeInTheDocument();
  });

  it('renders stat tiles from the latest snapshot (WEB-066)', async () => {
    renderWithClient(<Admin />);

    expect(await screen.findByRole('heading', { name: /^admin$/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelectorAll('.admin-stat')).toHaveLength(8);
    });
    const tiles = document.querySelectorAll('.admin-stat');
    expect(tiles[0]).toHaveTextContent('Users');
    expect(tiles[0]).toHaveTextContent(String(TEST_ANALYTICS_SNAPSHOT.metrics.users.total));
    expect(tiles[1]).toHaveTextContent('Active users');
    expect(tiles[1]).toHaveTextContent(String(TEST_ANALYTICS_SNAPSHOT.metrics.active_users.d7));
    expect(tiles[4]).toHaveTextContent(String(TEST_ANALYTICS_SNAPSHOT.metrics.batches.total));
    expect(tiles[7]).toHaveTextContent('Newsletter');
    expect(tiles[7]).toHaveTextContent(
      String(TEST_ANALYTICS_SNAPSHOT.metrics.newsletter!.subscribers),
    );
    // Ratios are computed from the stored counts: 34 active devices / 17 uploading users,
    // 63 devices / 42 owners, 24 partners / 20 people.
    expect(tiles[2]).toHaveTextContent('2 per uploading user');
    expect(tiles[3]).toHaveTextContent('1.5 per person with any');
    expect(tiles[5]).toHaveTextContent('1.2 per person with any');
  });

  it('shows device counts per platform and version, newest first (WEB-066)', async () => {
    renderWithClient(<Admin />);

    await waitFor(() => {
      expect(document.querySelectorAll('.admin-versions-platform')).toHaveLength(2);
    });
    const [android, linux] = Array.from(document.querySelectorAll('.admin-versions-platform'));
    // 0.1.10 sorts before 0.1.9, and unknown comes last.
    const rows = Array.from(linux!.querySelectorAll('li')).map((li) => li.textContent);
    expect(rows).toEqual(['0.1.1024', '0.1.95', 'unknown1']);
    expect(android).toHaveTextContent('0.1.1033');
  });

  it('copes with a snapshot lacking by_version (WEB-066)', async () => {
    const { by_version: _v, ...devices } = TEST_ANALYTICS_SNAPSHOT.metrics.devices;
    server.use(
      http.get(`${BASE}/admin/analytics`, () =>
        HttpResponse.json([
          {
            ...TEST_ANALYTICS_SNAPSHOT,
            metrics: { ...TEST_ANALYTICS_SNAPSHOT.metrics, devices },
          },
        ]),
      ),
    );
    renderWithClient(<Admin />);

    expect(
      await screen.findByText('This snapshot has no version counts. Refresh data to compute them.'),
    ).toBeInTheDocument();
    expect(document.querySelector('.admin-versions')).toBeNull();
  });

  it('handles old snapshots without uploading_users or newsletter (WEB-066, WEB-067)', async () => {
    const {
      uploading_users: _u,
      newsletter: _n,
      ...legacyMetrics
    } = TEST_ANALYTICS_SNAPSHOT.metrics;
    const oldSnapshot = {
      ...TEST_ANALYTICS_SNAPSHOT,
      day: '2026-09-17',
      metrics: { ...legacyMetrics, active_users: { d1: 9, d7: 17, d30: 25 } },
    };
    server.use(http.get(`${BASE}/admin/analytics`, () => HttpResponse.json([oldSnapshot])));

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await waitFor(() => {
      expect(document.querySelectorAll('.admin-stat')).toHaveLength(7);
    });
    expect(document.querySelectorAll('.admin-stat')[2]).toHaveTextContent('2 per uploading user');
    for (const tile of document.querySelectorAll('.admin-stat')) {
      expect(tile).not.toHaveTextContent('Newsletter');
    }
    const newsletterChart = document.querySelector('[data-key="newsletter.subscribers"]');
    expect(newsletterChart).toHaveTextContent('Not recorded in these snapshots.');

    await user.click(screen.getByRole('button', { name: /^table$/i }));
    const headers = Array.from(document.querySelectorAll('.admin-table thead th')).map(
      (th) => th.textContent,
    );
    const newsletterCol = headers.indexOf('Newsletter subscribers');
    expect(newsletterCol).toBeGreaterThan(0);
    const rowCells = document.querySelectorAll('.admin-table tbody tr td');
    expect(rowCells[newsletterCol]?.textContent).toBe('');
  });

  it('draws one chart per variable and lets any be hidden or shown (WEB-067)', async () => {
    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await waitFor(() => {
      expect(document.querySelectorAll('.admin-trend').length).toBeGreaterThan(20);
    });
    const count = document.querySelectorAll('.admin-trend').length;
    // Fixed variables plus one per platform in the fixture (android, linux).
    expect(screen.getByRole('img', { name: /^Devices on linux, 30 on/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Batches, 9,001 on/ })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: /^Newsletter subscribers, 128 on/ }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Batches' }));
    expect(document.querySelectorAll('.admin-trend')).toHaveLength(count - 1);
    expect(screen.queryByRole('img', { name: /^Batches, 9,001 on/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /hide all/i }));
    expect(document.querySelectorAll('.admin-trend')).toHaveLength(0);
    expect(screen.getByText(/every variable is hidden/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /show all/i }));
    expect(document.querySelectorAll('.admin-trend')).toHaveLength(count);
  });

  it('offers a table view of the same variables (WEB-067)', async () => {
    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.click(await screen.findByRole('button', { name: /^table$/i }));

    expect(screen.getByRole('columnheader', { name: 'Locked passwords' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Devices per person' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: TEST_ANALYTICS_SNAPSHOT.day })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '1.50' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '9,001' })).toBeInTheDocument();
  });

  it('prompts for a refresh when no snapshot exists yet (WEB-066)', async () => {
    server.use(http.get(`${BASE}/admin/analytics`, () => HttpResponse.json([])));

    renderWithClient(<Admin />);

    await waitFor(() => {
      expect(screen.getByText(/no snapshot yet/i)).toBeInTheDocument();
    });
  });

  it('calls the refresh endpoint and shows the new snapshot (WEB-066)', async () => {
    let refreshed = 0;
    server.use(
      http.get(`${BASE}/admin/analytics`, () => HttpResponse.json([])),
      http.post(`${BASE}/admin/analytics/refresh`, () => {
        refreshed += 1;
        return HttpResponse.json({
          ...TEST_ANALYTICS_SNAPSHOT,
          metrics: {
            ...TEST_ANALYTICS_SNAPSHOT.metrics,
            users: { ...TEST_ANALYTICS_SNAPSHOT.metrics.users, total: 77 },
          },
        });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.click(await screen.findByRole('button', { name: /refresh data/i }));

    await waitFor(() => {
      expect(refreshed).toBe(1);
      expect(document.querySelector('.admin-stat')).toHaveTextContent('77');
      expect(screen.getByRole('img', { name: /^Users, 77 on/ })).toBeInTheDocument();
    });
  });

  it('runs a preset and renders the results table (WEB-068)', async () => {
    const user = userEvent.setup();
    renderWithClient(<Admin />);

    const runPreset = await screen.findByRole('button', { name: /run preset/i });
    await waitFor(() => expect(runPreset).toBeEnabled());
    await user.click(runPreset);

    await waitFor(() => {
      expect(screen.getByRole('columnheader', { name: 'email' })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: 'test@example.com' })).toBeInTheDocument();
    });
  });

  it('downloads the current result as CSV (WEB-068)', async () => {
    const blobs: Blob[] = [];
    // happy-dom lacks the object-URL statics, so define them for this test.
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:test';
    });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    const runPreset = await screen.findByRole('button', { name: /run preset/i });
    await waitFor(() => expect(runPreset).toBeEnabled());
    await user.click(runPreset);
    await user.click(await screen.findByRole('button', { name: /download csv/i }));

    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs).toHaveLength(1);
    expect(await blobs[0].text()).toBe('email,created_at\r\ntest@example.com,1700000000000\r\n');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });

  it('runs raw SQL with the row limit and flags a truncated result (WEB-068)', async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/admin/query`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ columns: ['n'], rows: [[1]], truncated: true, rows_read: 7 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    const limitInput = await screen.findByLabelText(/row limit/i);
    expect(limitInput).toHaveValue(100);
    await user.clear(limitInput);
    await user.type(limitInput, '25');
    await user.type(screen.getByLabelText(/raw sql/i), 'SELECT 1 AS n');
    await user.click(screen.getByRole('button', { name: /run sql/i }));

    await waitFor(() => {
      expect(body).toEqual({ sql: 'SELECT 1 AS n', limit: 25 });
      expect(screen.getByRole('alert')).toHaveTextContent(/first 25 rows/i);
      expect(screen.getByRole('heading', { name: /7 rows read/i })).toBeInTheDocument();
    });
  });

  it('warns about an expensive result (WEB-068)', async () => {
    server.use(
      http.post(`${BASE}/admin/query`, () =>
        HttpResponse.json({ columns: ['n'], rows: [[1]], truncated: false, rows_read: 250_000 }),
      ),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    const runPreset = await screen.findByRole('button', { name: /run preset/i });
    await waitFor(() => expect(runPreset).toBeEnabled());
    await user.click(runPreset);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/read 250,000 rows/i);
    });
  });

  it('holds a full-scan query for confirmation and reruns it with allow_scan (WEB-068)', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${BASE}/admin/query`, async ({ request }) => {
        const body = (await request.json()) as { allow_scan?: boolean };
        bodies.push(body);
        if (!body.allow_scan) {
          return HttpResponse.json(
            {
              error: 'Query would scan a large table',
              details: { code: 'full_scan', tables: ['batches'], plan: ['SCAN batches'] },
            },
            { status: 400 },
          );
        }
        return HttpResponse.json({ columns: ['id'], rows: [], truncated: false, rows_read: 0 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.type(await screen.findByLabelText(/raw sql/i), 'SELECT * FROM batches');
    await user.click(screen.getByRole('button', { name: /run sql/i }));

    const runAnyway = await screen.findByRole('button', { name: /run anyway/i });
    expect(screen.getByRole('alert')).toHaveTextContent(/every row of batches/i);
    expect(screen.getByText('SCAN batches')).toBeInTheDocument();

    await user.click(runAnyway);

    await waitFor(() => {
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toEqual({ sql: 'SELECT * FROM batches', limit: 100, allow_scan: true });
      expect(screen.queryByRole('button', { name: /run anyway/i })).not.toBeInTheDocument();
      expect(screen.getByText('No rows.')).toBeInTheDocument();
    });
  });

  it('lists feature flags with their rollout and overrides (WEB-069)', async () => {
    renderWithClient(<Admin />);

    expect(await screen.findByRole('heading', { name: TEST_FEATURE_FLAG.key })).toBeInTheDocument();
    expect(screen.getByText('25% of users')).toBeInTheDocument();
    expect(screen.getByText('tester@example.com')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Description', { selector: '#flag-new_report_tab-description' }),
    ).toHaveValue(TEST_FEATURE_FLAG.description);
  });

  it('creates a flag (WEB-069)', async () => {
    let body: unknown;
    let key: unknown;
    server.use(
      http.put(`${BASE}/admin/flags/:key`, async ({ params, request }) => {
        key = params.key;
        body = await request.json();
        return HttpResponse.json({
          ...TEST_FEATURE_FLAG,
          key: params.key,
          rollout_percent: 10,
          description: 'Beta',
          overrides: [],
        });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.type(await screen.findByLabelText(/new flag key/i), 'beta');
    const percent = screen.getByLabelText('Rollout %', { selector: '#admin-flag-percent' });
    await user.clear(percent);
    await user.type(percent, '10');
    await user.type(
      screen.getByLabelText('Description', { selector: '#admin-flag-description' }),
      'Beta',
    );
    await user.click(screen.getByRole('button', { name: /create flag/i }));

    await waitFor(() => {
      expect(key).toBe('beta');
      expect(body).toEqual({ rollout_percent: 10, description: 'Beta' });
      expect(screen.getByRole('heading', { name: 'beta' })).toBeInTheDocument();
    });
  });

  it('sets and removes a user override (WEB-069)', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put(`${BASE}/admin/flags/:key/users`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(TEST_FEATURE_FLAG);
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.type(await screen.findByLabelText(/user email/i), 'someone@example.com');
    await user.selectOptions(screen.getByLabelText(/^override$/i), 'off');
    await user.click(screen.getByRole('button', { name: /set override/i }));
    await user.click(
      screen.getByRole('button', { name: /remove override for tester@example.com/i }),
    );

    await waitFor(() => {
      expect(bodies).toEqual([
        { email: 'someone@example.com', enabled: false },
        { email: 'tester@example.com', enabled: null },
      ]);
    });
  });

  it('deletes a flag after confirming (WEB-069, WEB-020)', async () => {
    let deleted: unknown;
    server.use(
      http.delete(`${BASE}/admin/flags/:key`, ({ params }) => {
        deleted = params.key;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await screen.findByRole('heading', { name: TEST_FEATURE_FLAG.key });
    await user.click(screen.getAllByRole('button', { name: /^delete flag$/i })[0]);
    expect(deleted).toBeUndefined();
    const confirm = screen.getAllByRole('button', { name: /^delete flag$/i });
    await user.click(confirm[confirm.length - 1]);

    await waitFor(() => {
      expect(deleted).toBe(TEST_FEATURE_FLAG.key);
      expect(screen.getByText(/no feature flags yet/i)).toBeInTheDocument();
    });
  });

  it('lists announcements with their level, platforms and version rule (WEB-072)', async () => {
    renderWithClient(<Admin />);

    expect(await screen.findByText(TEST_ANNOUNCEMENT.message)).toBeInTheDocument();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByText('Windows, macOS')).toBeInTheDocument();
    expect(screen.getByText('Versions below 0.2.0')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: TEST_ANNOUNCEMENT.url! })).toHaveAttribute(
      'href',
      TEST_ANNOUNCEMENT.url,
    );
  });

  it('says so when there are no announcements (WEB-072)', async () => {
    server.use(http.get(`${BASE}/admin/announcements`, () => HttpResponse.json([])));
    renderWithClient(<Admin />);

    expect(await screen.findByText('No announcements. Devices show nothing.')).toBeInTheDocument();
  });

  it('creates an announcement for chosen platforms (WEB-072)', async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/admin/announcements`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          ...TEST_ANNOUNCEMENT,
          id: '00000000-0000-4000-8000-00000000a002',
          message: 'Please update',
          url: null,
          level: 'warning',
          platforms: ['android'],
          below_version: '0.2.0',
        });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await user.type(await screen.findByLabelText('Message'), '  Please update  ');
    await user.selectOptions(screen.getByLabelText('Level'), 'warning');
    await user.type(screen.getByLabelText('Show only below version'), '0.2.0');
    await user.click(screen.getByLabelText('All platforms'));
    const create = screen.getByRole('button', { name: /create announcement/i });
    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText('Android'));
    await user.click(create);

    await waitFor(() => {
      expect(body).toEqual({
        message: 'Please update',
        url: null,
        level: 'warning',
        platforms: ['android'],
        below_version: '0.2.0',
      });
      expect(screen.getByText('Please update')).toBeInTheDocument();
    });
  });

  it('edits an announcement from a prefilled dialog (WEB-072)', async () => {
    let body: unknown;
    let id: unknown;
    server.use(
      http.put(`${BASE}/admin/announcements/:id`, async ({ params, request }) => {
        id = params.id;
        body = await request.json();
        return HttpResponse.json({ ...TEST_ANNOUNCEMENT, ...(body as object), id: params.id });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await screen.findByText(TEST_ANNOUNCEMENT.message);
    await user.click(screen.getByRole('button', { name: /^edit$/i }));

    const dialog = screen.getByText('Edit announcement').closest('dialog')!;
    const message = within(dialog).getByLabelText('Message');
    expect(message).toHaveValue(TEST_ANNOUNCEMENT.message);
    expect(within(dialog).getByLabelText('Link (optional)')).toHaveValue(TEST_ANNOUNCEMENT.url);
    expect(within(dialog).getByLabelText('Level')).toHaveValue('urgent');
    expect(within(dialog).getByLabelText('Show only below version')).toHaveValue('0.2.0');
    expect(within(dialog).getByLabelText('Windows')).toBeChecked();
    expect(within(dialog).getByLabelText('macOS')).toBeChecked();
    expect(within(dialog).getByLabelText('Android')).not.toBeChecked();

    await user.clear(message);
    await user.type(message, 'Updated message');
    await user.click(within(dialog).getByRole('button', { name: /^save changes$/i }));

    await waitFor(() => {
      expect(id).toBe(TEST_ANNOUNCEMENT.id);
      expect(body).toEqual({
        message: 'Updated message',
        url: TEST_ANNOUNCEMENT.url,
        level: 'urgent',
        platforms: ['windows', 'macos'],
        below_version: '0.2.0',
      });
      expect(screen.getByText('Updated message')).toBeInTheDocument();
    });
  });

  it('drops unsaved edits when the dialog is closed (WEB-072)', async () => {
    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await screen.findByText(TEST_ANNOUNCEMENT.message);
    await user.click(screen.getByRole('button', { name: /^edit$/i }));
    const dialog = screen.getByText('Edit announcement').closest('dialog')!;
    await user.clear(within(dialog).getByLabelText('Message'));
    await user.type(within(dialog).getByLabelText('Message'), 'Not saved');
    await user.click(within(dialog).getByRole('button', { name: /close/i }));
    await user.click(screen.getByRole('button', { name: /^edit$/i }));

    expect(within(dialog).getByLabelText('Message')).toHaveValue(TEST_ANNOUNCEMENT.message);
  });

  it('deletes an announcement after confirming (WEB-072, WEB-020)', async () => {
    let deleted: unknown;
    server.use(
      http.delete(`${BASE}/admin/announcements/:id`, ({ params }) => {
        deleted = params.id;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Admin />);

    await screen.findByText(TEST_ANNOUNCEMENT.message);
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(deleted).toBeUndefined();
    await user.click(screen.getByRole('button', { name: /^delete announcement$/i }));

    await waitFor(() => {
      expect(deleted).toBe(TEST_ANNOUNCEMENT.id);
      expect(screen.getByText('No announcements. Devices show nothing.')).toBeInTheDocument();
    });
  });
});
