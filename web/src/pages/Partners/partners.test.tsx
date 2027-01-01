import { screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { useState } from 'preact/hooks';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_DEVICES, TEST_WATCHER, TEST_WATCHING } from '../../mocks/fixtures';
import { renderWithClient } from '../../test-utils';
import { Partners } from './index';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

describe('Partners — sections (WEB-049)', () => {
  it('shows "You monitor" section heading', async () => {
    renderWithClient(<Partners />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /you monitor/i })).toBeInTheDocument();
    });
  });

  it('shows "Monitor you" section heading', async () => {
    renderWithClient(<Partners />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /monitor you/i })).toBeInTheDocument();
    });
  });

  it('renders accepted watcher name (WEB-051)', async () => {
    renderWithClient(<Partners />);
    await waitFor(() => {
      expect(screen.getByText(TEST_WATCHER.user.name!)).toBeInTheDocument();
    });
  });

  it('renders accepted watching partner name (WEB-050)', async () => {
    renderWithClient(<Partners />);
    await waitFor(() => {
      expect(screen.getByText(TEST_WATCHING.user.name!)).toBeInTheDocument();
    });
  });

  it('shows empty messages when there are no partners (WEB-050, WEB-051)', async () => {
    server.use(
      http.get(`${BASE}/partner`, () => HttpResponse.json({ watchers: [], watching: [] })),
    );
    renderWithClient(<Partners />);
    await waitFor(() => {
      expect(screen.getByText('No one can monitor you yet.')).toBeInTheDocument();
      expect(screen.getByText('You cannot monitor anyone yet.')).toBeInTheDocument();
    });
  });
});

describe('Partners — refresh on open (WEB-049, WEB-012)', () => {
  it('shows the cached partners on reopen and then refetches partners and devices', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen((o) => !o)}>
            toggle
          </button>
          {open && <Partners />}
        </>
      );
    }

    renderWithClient(<Harness />);
    await screen.findByText(TEST_WATCHING.user.name!);
    await user.click(screen.getByRole('button', { name: 'toggle' }));

    let resolvePartners: (() => void) | undefined;
    let deviceFetches = 0;
    server.use(
      http.get(
        `${BASE}/partner`,
        () =>
          new Promise((resolve) => {
            resolvePartners = () =>
              resolve(
                HttpResponse.json({
                  watchers: [TEST_WATCHER],
                  watching: [{ ...TEST_WATCHING, user: { ...TEST_WATCHING.user, name: 'Robert' } }],
                }),
              );
          }),
      ),
      http.get(`${BASE}/device`, () => {
        deviceFetches++;
        return HttpResponse.json(TEST_DEVICES);
      }),
    );

    await user.click(screen.getByRole('button', { name: 'toggle' }));
    // Cached copy renders immediately while the refetch is in flight.
    expect(screen.getByText(TEST_WATCHING.user.name!)).toBeInTheDocument();

    await waitFor(() => expect(resolvePartners).toBeDefined());
    resolvePartners?.();
    expect(await screen.findByText('Robert')).toBeInTheDocument();
    expect(screen.queryByText(TEST_WATCHING.user.name!)).not.toBeInTheDocument();
    await waitFor(() => expect(deviceFetches).toBe(1));
  });
});

describe('Partners — monitored device list (WEB-050)', () => {
  it("lists a watched account's devices with their status", async () => {
    server.use(
      http.get(`${BASE}/device`, () =>
        HttpResponse.json([
          { ...TEST_DEVICES[1], owner: TEST_WATCHING.user.id },
          { ...TEST_DEVICES[0], owner: TEST_WATCHING.user.id, status: 'logged_out' },
        ]),
      ),
    );
    renderWithClient(<Partners />);

    expect(
      await screen.findByRole('heading', { name: /^devices \(last seen\)$/i }),
    ).toBeInTheDocument();

    const rowOf = async (name: string) =>
      (await screen.findByRole('button', { name: new RegExp(name, 'i') })).closest(
        '.partner-device-row',
      )!;

    const row = await rowOf(TEST_DEVICES[0].name);
    expect(row).toHaveTextContent('Deactivated');
    // last_batch_at is seconds old in the fixtures, so it renders in the compact form.
    expect(row).toHaveTextContent('(now)');
    expect(await rowOf(TEST_DEVICES[1].name)).toHaveTextContent('Online');

    // Each status tag links to the section of the help page explaining it.
    expect(row.querySelector('a.device-status-badge')).toHaveAttribute(
      'href',
      expect.stringContaining('/help/web/device-status#deactivated'),
    );
  });
});

describe('Partners — monitored account with no devices (WEB-050)', () => {
  it('says "No devices" under the heading', async () => {
    server.use(http.get(`${BASE}/device`, () => HttpResponse.json([])));
    renderWithClient(<Partners />);

    expect(await screen.findByText('No devices')).toBeInTheDocument();
  });
});

describe('Partners — more devices dialog (WEB-050)', () => {
  it('opens a dialog listing every device when "+N more" is clicked', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 6 }, (_, i) => ({
      ...TEST_DEVICES[0],
      id: `many-device-${i}`,
      name: `Device ${i}`,
      owner: TEST_WATCHING.user.id,
    }));
    server.use(http.get(`${BASE}/device`, () => HttpResponse.json(many)));
    renderWithClient(<Partners />);

    const moreBtn = await screen.findByRole('button', { name: /\+2 more devices/i });
    // The card itself lists only the first four.
    expect(screen.queryByRole('button', { name: /Device 5/ })).not.toBeInTheDocument();

    await user.click(moreBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Device 5/ })).toBeInTheDocument();
    });
    expect(screen.getAllByRole('button', { name: /^close$/i }).length).toBeGreaterThan(0);
  });
});

describe('Partners — Invite partner dialog (WEB-051)', () => {
  it('opens the invite dialog with an email input', async () => {
    const user = userEvent.setup();
    renderWithClient(<Partners />);

    const inviteBtn = await screen.findByRole('button', { name: /invite partner/i });
    await user.click(inviteBtn);

    expect(screen.getByPlaceholderText('partner@example.com')).toBeInTheDocument();
  });

  it('calls POST /partner when invite is submitted', async () => {
    let inviteBody: unknown;
    server.use(
      http.post(`${BASE}/partner`, async ({ request }) => {
        inviteBody = await request.json();
        return HttpResponse.json({ id: 'new-1', invite_token: 'tok' });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Partners />);

    const inviteBtn = await screen.findByRole('button', { name: /invite partner/i });
    await user.click(inviteBtn);

    const emailInput = screen.getByPlaceholderText('partner@example.com');
    await user.type(emailInput, 'alice@example.com');
    await user.click(screen.getByRole('button', { name: /send invite/i }));

    await waitFor(() => {
      expect((inviteBody as { email: string }).email).toBe('alice@example.com');
    });
  });

  it('shows an invite error inline in the dialog', async () => {
    server.use(
      http.post(`${BASE}/partner`, () =>
        HttpResponse.json({ error: 'Already a partner' }, { status: 409 }),
      ),
    );

    const user = userEvent.setup();
    renderWithClient(<Partners />);

    await user.click(await screen.findByRole('button', { name: /invite partner/i }));
    await user.type(screen.getByPlaceholderText('partner@example.com'), 'alice@example.com');
    await user.click(screen.getByRole('button', { name: /send invite/i }));

    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(dialog.querySelector('.vi-field__error')).toBeInTheDocument();
    });
  });
});

describe('Partners — failed invites (WEB-052)', () => {
  const failedInvite = {
    id: 'watcher-failed',
    user: { email: 'typo@example.com' },
    status: 'invite_failed' as const,
  };

  it('shows a failed invite and resends it to a corrected email', async () => {
    const user = userEvent.setup();
    let watchers: unknown[] = [failedInvite];
    let resendBody: unknown;
    server.use(
      http.get(`${BASE}/partner`, () => HttpResponse.json({ watchers, watching: [] })),
      http.post(`${BASE}/partner`, async ({ request }) => {
        resendBody = await request.json();
        watchers = [{ id: 'watcher-new', user: { email: 'right@example.com' }, status: 'pending' }];
        return HttpResponse.json({ id: 'watcher-new', status: 'pending' });
      }),
    );
    renderWithClient(<Partners />);

    expect(await screen.findByText('Email invite failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend invite' }));

    const input = screen.getByDisplayValue('typo@example.com');
    await user.clear(input);
    await user.type(input, 'right@example.com');
    const dialog = input.closest('dialog')!;
    await user.click(within(dialog).getByRole('button', { name: 'Resend invite' }));

    await waitFor(() => {
      expect(resendBody).toEqual({ email: 'right@example.com', replace_id: 'watcher-failed' });
      expect(screen.getByText('right@example.com')).toBeInTheDocument();
      expect(screen.queryByText('Email invite failed')).not.toBeInTheDocument();
    });
  });

  it('does not offer a resend for an ordinary pending invite', async () => {
    server.use(
      http.get(`${BASE}/partner`, () =>
        HttpResponse.json({
          watchers: [{ ...failedInvite, status: 'pending' }],
          watching: [],
        }),
      ),
    );
    renderWithClient(<Partners />);

    expect(await screen.findByText('Pending')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend invite' })).not.toBeInTheDocument();
  });
});

describe('Partners — where Remove sits (WEB-049)', () => {
  it.each(
    (['watching', 'watchers'] as const).flatMap((section) =>
      (['accepted', 'pending', 'invite_failed'] as const).map((status) => ({ section, status })),
    ),
  )(
    'puts Remove last in the action row of a $status card in $section (WEB-049)',
    async ({ section, status }) => {
      const partner = { ...(section === 'watching' ? TEST_WATCHING : TEST_WATCHER), status };
      server.use(
        http.get(`${BASE}/partner`, () =>
          HttpResponse.json({ watching: [], watchers: [], [section]: [partner] }),
        ),
      );
      renderWithClient(<Partners />);

      const remove = await screen.findByRole('button', { name: 'Remove' });
      const actions = remove.closest<HTMLElement>('.vi-card-actions');
      expect(actions).not.toBeNull();
      expect([...within(actions!).getAllByRole('button')].pop()).toBe(remove);
    },
  );
});

describe('Partners — loading (WEB-049, WEB-009)', () => {
  it('shows a spinner in both sections until the lists arrive, and only then "none yet" (WEB-049)', async () => {
    let respond: (() => void) | undefined;
    server.use(
      http.get(
        `${BASE}/partner`,
        () =>
          new Promise((resolve) => {
            respond = () => resolve(HttpResponse.json({ watchers: [], watching: [] }));
          }),
      ),
    );
    renderWithClient(<Partners />);

    await waitFor(() => expect(respond).toBeDefined());
    expect(screen.getAllByRole('status', { name: 'Loading' })).toHaveLength(2);
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.queryByText('No one can monitor you yet.')).not.toBeInTheDocument();
    expect(screen.queryByText('You cannot monitor anyone yet.')).not.toBeInTheDocument();

    respond!();

    expect(await screen.findByText('No one can monitor you yet.')).toBeInTheDocument();
    expect(screen.getByText('You cannot monitor anyone yet.')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
  });
});
