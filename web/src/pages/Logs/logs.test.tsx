import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { renderWithClient } from '../../test-utils';
import { server } from '../../mocks/server';
import { TEST_DEVICES, TEST_WATCHING } from '../../mocks/fixtures';
import type { FeedLog } from './types';
import { Logs } from './index';
import { formatDayAndTime, LOG_CATEGORIES, LogDetailDialog } from './shared';

const DEFAULT_SAMPLE_LOGS: FeedLog[] = [
  {
    id: 'log-login',
    device_id: TEST_DEVICES[0].id,
    ts: Date.now(),
    created_at: Date.now(),
    type: 'lifecycle',
    data: { kind: 'system_login', utc_ms: Date.now() },
  },
];

// Reassignable per test (see "Logs — skipped screenshots filter" below), and
// read lazily by the mocked `cacheQuery` below, so a test can swap in its own
// fixture without disturbing the others. Reset after every test.
let SAMPLE_LOGS: FeedLog[] = DEFAULT_SAMPLE_LOGS;
// Likewise for a sync failure the mocked `cacheQuery` reports on its final update.
let SYNC_ERROR: { kind: string; message: string } | undefined;
const cacheQueryCalls = vi.fn();
afterEach(() => {
  SAMPLE_LOGS = DEFAULT_SAMPLE_LOGS;
  SYNC_ERROR = undefined;
  cacheQueryCalls.mockClear();
  // `useUrlState` persists filters into `window.location` via
  // `history.replaceState`, which — unlike component state — isn't torn down
  // between tests by @testing-library's auto-cleanup. Without this, a filter
  // set by one test (e.g. the "type filter" tests below) leaks into the next
  // test's initial render.
  window.history.replaceState({}, '', window.location.pathname);
});

const { loadEventImage } = vi.hoisted(() => ({
  loadEventImage: vi.fn<(viewerId: string, eventId: string) => Promise<Uint8Array | undefined>>(),
}));
vi.mock('../../utils/api/event-image', () => ({ loadEventImage }));

vi.mock('../../utils/cache/client', () => ({
  cacheClient: {
    setSession: vi.fn(),
    cacheQuery: (
      _query: unknown,
      cb: (update: {
        logs: FeedLog[];
        replace: boolean;
        done: boolean;
        processed: number;
        total: number;
        error?: { kind: string; message: string };
      }) => void,
    ) => {
      cacheQueryCalls();
      // Real cache client delivers updates over a BroadcastChannel/worker, so the
      // callback always fires asynchronously — mirror that here, since calling it
      // synchronously would race the effect's own `setLogResult(initial)` call.
      Promise.resolve().then(() => {
        cb({
          logs: SAMPLE_LOGS,
          replace: true,
          done: true,
          processed: 1,
          total: 1,
          ...(SYNC_ERROR ? { error: SYNC_ERROR } : {}),
        });
      });
    },
    refetch: vi.fn(),
    clearCache: vi.fn().mockResolvedValue(undefined),
    deleteDeviceData: vi.fn().mockResolvedValue(undefined),
    getEventImage: vi.fn().mockResolvedValue(null),
  },
}));

// NOTE: The SQLite/OPFS cache worker is not available in the happy-dom test environment.
// The component handles a null cacheClient gracefully (cacheQuery is a no-op), so
// the UI renders correctly with empty log lists.

describe('Logs — header (WEB-038)', () => {
  it('shows "My activity" heading by default', async () => {
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^my activity$/i, level: 1 })).toBeInTheDocument();
    });
  });
});

describe('Logs — device dropdown (WEB-039, WEB-038)', () => {
  it('shows device names in the device dropdown after devices load', async () => {
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: TEST_DEVICES[0].name })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: TEST_DEVICES[1].name })).toBeInTheDocument();
    });
  });

  it('selecting a device updates the heading', async () => {
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    // Wait for device options to appear, then get the parent select
    const deviceOpts = await screen.findAllByRole('option', { name: TEST_DEVICES[0].name });
    const deviceSelect = deviceOpts[0].closest('select')!;

    await user.selectOptions(deviceSelect, [TEST_DEVICES[0].name]);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: new RegExp(TEST_DEVICES[0].name, 'i'), level: 1 }),
      ).toBeInTheDocument();
    });
  });
});

describe('Logs — deactivated device (WEB-038)', () => {
  it('tags the heading when the selected device is logged out', async () => {
    const user = userEvent.setup();
    const loggedOut = { ...TEST_DEVICES[0], status: 'logged_out' as const };
    server.use(
      http.get(`http://localhost:8787/${CURRENT_API_VERSION}/device`, () =>
        HttpResponse.json([loggedOut, TEST_DEVICES[1]]),
      ),
    );
    renderWithClient(<Logs />);

    const deviceOpts = await screen.findAllByRole('option', { name: loggedOut.name });
    await user.selectOptions(deviceOpts[0].closest('select')!, [loggedOut.name]);

    await waitFor(() => {
      expect(screen.getByText('Deactivated')).toBeInTheDocument();
    });
  });

  it('leaves the heading untagged for an active device', async () => {
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    const deviceOpts = await screen.findAllByRole('option', { name: TEST_DEVICES[0].name });
    await user.selectOptions(deviceOpts[0].closest('select')!, [TEST_DEVICES[0].name]);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: new RegExp(TEST_DEVICES[0].name, 'i'), level: 1 }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('Deactivated')).not.toBeInTheDocument();
  });
});

describe('Logs — filter panel (WEB-039)', () => {
  it('renders the filter toggle button', async () => {
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /edit filters/i })).toBeInTheDocument();
    });
  });

  it('opens the filter panel on click and shows risk select', async () => {
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    const filterBtn = await screen.findByRole('button', { name: /edit filters/i });
    await user.click(filterBtn);

    await waitFor(() => {
      expect(screen.getByText(/activity filters/i)).toBeInTheDocument();
    });
  });
});

describe('Logs — view switching (WEB-043)', () => {
  it('shows List and Gallery navigation links', async () => {
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByRole('link', { name: /list/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /gallery/i })).toBeInTheDocument();
    });
  });
});

describe('Logs — type filter (WEB-039, WEB-041)', () => {
  it('offers kind/reason-specific categories, not just generic types', async () => {
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'System Login' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Suspend Detected' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Daily Check-in' })).toBeInTheDocument();
    });
    expect(LOG_CATEGORIES).toContain('System Login');
  });

  it('matches a lifecycle log against its specific kind category, not the generic type', async () => {
    // NOTE: LogsList virtualizes rows via @tanstack/react-virtual, which doesn't paint
    // items in happy-dom (no real layout/ResizeObserver signal), so we can't assert on
    // rendered row text here. Instead we assert on the "No activity found." empty state,
    // which the list only shows when the *filtered* item count is truly zero — a
    // faithful proxy for whether the type filter matched.
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    await waitFor(() => {
      expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    });

    const typeSelect = screen
      .getByRole('option', { name: 'System Login' })
      .closest('select') as HTMLSelectElement;

    // Regression for the `{ ...item, data: {} }` bug: stripping `data` made every
    // lifecycle log resolve to the generic "Activity" category, so a specific-kind
    // filter like "System Login" would never match and the log would disappear.
    await user.selectOptions(typeSelect, 'System Login');
    await waitFor(() => {
      expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    });

    await user.selectOptions(typeSelect, 'Suspend Detected');
    await waitFor(() => {
      expect(screen.getByText('No activity found.')).toBeInTheDocument();
    });
  });
});

describe('Logs — skipped screenshots filter (WEB-039)', () => {
  const skippedLog: FeedLog = {
    id: 'log-skipped',
    device_id: TEST_DEVICES[0].id,
    ts: Date.now(),
    created_at: Date.now(),
    type: 'screenshot_skipped',
    data: { reason: 'locked_or_screensaver' },
  };

  it('hides skipped screenshots by default', async () => {
    SAMPLE_LOGS = [skippedLog];
    renderWithClient(<Logs />);
    await waitFor(() => {
      expect(screen.getByText('No activity found.')).toBeInTheDocument();
    });
  });

  it('shows skipped screenshots once "Show skipped screenshots" is checked', async () => {
    SAMPLE_LOGS = [skippedLog];
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    await waitFor(() => {
      expect(screen.getByText('No activity found.')).toBeInTheDocument();
    });

    const [checkbox] = screen.getAllByRole('checkbox', { name: /show skipped screenshots/i });
    await user.click(checkbox);

    await waitFor(() => {
      expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    });
  });

  it('always shows skipped screenshots when explicitly filtering to that type', async () => {
    SAMPLE_LOGS = [skippedLog];
    const user = userEvent.setup();
    renderWithClient(<Logs />);

    await waitFor(() => {
      expect(screen.getByText('No activity found.')).toBeInTheDocument();
    });

    const typeSelect = screen
      .getByRole('option', { name: 'System Login' })
      .closest('select') as HTMLSelectElement;
    await user.selectOptions(typeSelect, 'Screenshot Skipped');

    await waitFor(() => {
      expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    });
  });
});

describe('Logs — URL-driven filters (#659) (WEB-039)', () => {
  it('clears the device filter when the URL loses device_id', async () => {
    window.history.replaceState({}, '', `/logs?device_id=${TEST_DEVICES[0].id}`);
    renderWithClient(<Logs />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: new RegExp(TEST_DEVICES[0].name, 'i'), level: 1 }),
      ).toBeInTheDocument();
    });

    // What clicking "My activity" in the sidebar does: preact-iso's LocationProvider
    // navigates by listening for popstate.
    window.history.pushState({}, '', '/logs');
    window.dispatchEvent(new PopStateEvent('popstate'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^my activity$/i, level: 1 })).toBeInTheDocument();
    });
  });
});

describe('Logs — date range in the browser time zone (WEB-039)', () => {
  const realTimeZone = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (realTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = realTimeZone;
  });

  // Each `now` falls on another date in UTC, or is far enough from UTC for its midnight to.
  it.each([
    ['Australia/Sydney', '2026-12-30T09:00', '2026-12-30T08:00', true],
    ['Europe/Berlin', '2026-12-31T00:30', '2026-12-31T00:10', true],
    ['America/New_York', '2026-12-30T19:30', '2026-12-29T20:00', true],
    ['America/New_York', '2026-12-30T19:30', '2026-12-28T23:00', false],
    ['Europe/Berlin', '2026-12-30T13:00', '2026-12-28T23:00', false],
  ])('in %s at %s, "Past day" with a log from %s: shown is %s', async (zone, now, at, shown) => {
    process.env.TZ = zone;
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    const ts = new Date(at).getTime();
    SAMPLE_LOGS = [{ ...DEFAULT_SAMPLE_LOGS[0], ts, created_at: ts }];
    renderWithClient(<Logs />);

    // The empty state stands in for the rows, which do not paint here (see above).
    await waitFor(() => expect(cacheQueryCalls).toHaveBeenCalled());
    await waitFor(() => {
      const empty = screen.queryByText('No activity found.');
      if (shown) expect(empty).not.toBeInTheDocument();
      else expect(empty).toBeInTheDocument();
    });
  });
});

describe('Logs — gallery is the default view (#661) (WEB-042, WEB-039)', () => {
  it('shows non-image logs and the type filter in the default (gallery) view', async () => {
    window.history.replaceState({}, '', '/logs');
    renderWithClient(<Logs />);

    // DEFAULT_SAMPLE_LOGS holds a single lifecycle log with no image — before
    // #661 the gallery dropped it and fell back to the empty state.
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'System Login' })).toBeInTheDocument();
    });
    expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
  });
});

describe('LogDetailDialog — prev/next navigation (#660) (WEB-044)', () => {
  const item = DEFAULT_SAMPLE_LOGS[0];

  // Virtualised rows don't paint in happy-dom (see the note above), so drive the
  // dialog directly rather than opening it from the gallery.
  function renderDialog(onPrev: () => void, onNext: () => void) {
    return render(
      <LogDetailDialog
        item={item}
        deviceName={() => TEST_DEVICES[0].name}
        onClose={() => {}}
        viewerId="user-1"
        onPrev={onPrev}
        onNext={onNext}
      />,
    );
  }

  it('steps with the arrow keys', async () => {
    const user = userEvent.setup();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    renderDialog(onPrev, onNext);

    await user.keyboard('{ArrowRight}');
    expect(onNext).toHaveBeenCalledTimes(1);

    await user.keyboard('{ArrowLeft}');
    expect(onPrev).toHaveBeenCalledTimes(1);
  });

  it('drops the previous screenshot when stepping onto a log without one', async () => {
    const imageItem: FeedLog = {
      ...item,
      id: 'log-screenshot',
      type: 'screenshot',
      data: {},
      image_w: 100,
      image_h: 50,
    };

    loadEventImage.mockResolvedValueOnce(new Uint8Array([82, 73, 70, 70]));
    const { rerender } = render(
      <LogDetailDialog
        item={imageItem}
        deviceName={() => TEST_DEVICES[0].name}
        onClose={() => {}}
        viewerId="user-1"
      />,
    );
    await waitFor(() => {
      expect(screen.getByAltText('screenshot')).toBeInTheDocument();
    });

    rerender(
      <LogDetailDialog
        item={item}
        deviceName={() => TEST_DEVICES[0].name}
        onClose={() => {}}
        viewerId="user-1"
      />,
    );
    await waitFor(() => {
      expect(screen.queryByAltText('screenshot')).not.toBeInTheDocument();
    });
  });

  it('steps when the on-screen arrows are clicked', async () => {
    const user = userEvent.setup();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    renderDialog(onPrev, onNext);

    await user.click(screen.getByRole('button', { name: /next entry/i }));
    expect(onNext).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /previous entry/i }));
    expect(onPrev).toHaveBeenCalledTimes(1);
  });
});

describe('LogDetailDialog — per-image scoring details (WEB-044)', () => {
  function renderScreenshot(data: Record<string, unknown>) {
    const item: FeedLog = {
      ...DEFAULT_SAMPLE_LOGS[0],
      id: 'log-scored',
      type: 'screenshot',
      data: { content_type: 'image/webp', ...data },
    };
    render(
      <LogDetailDialog
        item={item}
        deviceName={() => TEST_DEVICES[0].name}
        onClose={() => {}}
        viewerId="user-1"
      />,
    );
  }

  it('lists each image the client scored in the Advanced dialog', async () => {
    const user = userEvent.setup();
    renderScreenshot({
      nsfw_detection: 0.8999999761581543,
      model_runs: 3,
      images: [
        {
          x: 40,
          y: 120,
          width: 640,
          height: 360,
          skin: 0.62,
          nsfw: 0.97,
          mirrored: 0.95,
          score: 0.83,
        },
        { x: 700, y: 120, width: 200, height: 150, skin: 0.03 },
        { x: 0, y: 500, width: 300, height: 300, skin: 0, gray: true, nsfw: 0.12, score: 0 },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(screen.getByText('3 images were found on the screen. 2 of them were checked by the model.')).toBeInTheDocument();
    expect(screen.getByText('640×360')).toBeInTheDocument();
    expect(screen.getByText('0.95')).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();
    expect(screen.getByText('Gray')).toBeInTheDocument();
    // Other metadata keeps its list, with float noise rounded off.
    expect(screen.getByText('model_runs')).toBeInTheDocument();
    expect(screen.getByText('0.9')).toBeInTheDocument();
  });

  it('says the whole screen was checked when no separate images were found (WEB-044)', async () => {
    const user = userEvent.setup();
    renderScreenshot({ images: [], app: 'Notepad' });
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(
      screen.getByText('No separate images were found, so the whole screen was checked.'),
    ).toBeInTheDocument();
    expect(screen.getByText('App on screen')).toBeInTheDocument();
  });

  it('still shows whole-frame scores from clients without per-image scoring', async () => {
    const user = userEvent.setup();
    renderScreenshot({ skin_detection: 0.42, nsfw_detection: 0.875 });
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(screen.getByText('skin_detection')).toBeInTheDocument();
    expect(screen.getByText('0.42')).toBeInTheDocument();
    expect(screen.getByText('nsfw_detection')).toBeInTheDocument();
    expect(screen.getByText('0.875')).toBeInTheDocument();
    expect(screen.queryByText('Images')).not.toBeInTheDocument();
  });

  it('still opens Advanced for a screenshot with no scores at all', async () => {
    const user = userEvent.setup();
    renderScreenshot({});
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(screen.getByText('content_type')).toBeInTheDocument();
    expect(screen.queryByText('Images')).not.toBeInTheDocument();
  });

  it('ignores an images field that is not a list', async () => {
    const user = userEvent.setup();
    renderScreenshot({ skin_detection: 0.1, images: 'unexpected' });
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(screen.getByText('skin_detection')).toBeInTheDocument();
    expect(screen.queryByText('Images')).not.toBeInTheDocument();
  });

  it('skips malformed image entries instead of failing', async () => {
    const user = userEvent.setup();
    renderScreenshot({
      images: [null, 7, { x: 0, y: 0, width: 50, height: 40, skin: 'bad', nsfw: 0.5 }],
    });
    await user.click(screen.getByRole('button', { name: 'Advanced details' }));

    expect(screen.getByText('1 image was found on the screen. 1 of them was checked by the model.')).toBeInTheDocument();
    expect(screen.getByText('50×40')).toBeInTheDocument();
  });
});

describe('Logs — sync errors (WEB-040)', () => {
  it('shows a network failure instead of "Activity synced", and retries on request', async () => {
    SYNC_ERROR = { kind: 'timeout', message: 'signal timed out' };
    renderWithClient(<Logs />);

    expect(await screen.findByText("We couldn't sync your activity")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More information' }));
    expect(
      screen.getByText("The server couldn't be reached. Showing saved activity."),
    ).toBeInTheDocument();
    expect(screen.queryByText('Activity synced')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    const callsBefore = cacheQueryCalls.mock.calls.length;

    SYNC_ERROR = undefined;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Activity synced')).toBeInTheDocument();
    expect(cacheQueryCalls.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('tells the user to close other tabs when another tab holds the cache', async () => {
    SYNC_ERROR = { kind: 'cache-locked', message: 'NoModificationAllowedError' };
    renderWithClient(<Logs />);

    await userEvent.click(await screen.findByRole('button', { name: 'More information' }));
    expect(
      await screen.findByText(
        'Another Virtue tab is using saved activity. Close other Virtue tabs, then select Try again.',
      ),
    ).toBeInTheDocument();
  });
});

const selectWith = (options: HTMLElement[]) => options[0].closest('select') as HTMLSelectElement;

describe('Logs — filters and history (WEB-039)', () => {
  it('pushes a history entry per filter change, so Back undoes it', async () => {
    window.history.replaceState({}, '', '/logs');
    const user = userEvent.setup();
    renderWithClient(<Logs />);
    const range = selectWith(await screen.findAllByRole('option', { name: 'Past week' }));

    await user.selectOptions(range, 'week');
    await waitFor(() => expect(window.location.search).toBe('?range=week'));

    window.history.back();
    await waitFor(() => expect(window.location.search).toBe(''));
    await waitFor(() =>
      expect(selectWith(screen.getAllByRole('option', { name: 'Past week' })).value).toBe('day'),
    );
  });

  it('replaces, not pushes, when dropping an unknown device_id', async () => {
    window.history.replaceState({}, '', '/start');
    window.history.pushState({}, '', '/logs?device_id=not-a-device');
    renderWithClient(<Logs />);
    await waitFor(() => expect(window.location.search).toBe(''));

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/start'));
  });

  it('shows the defaults for unknown range, concern and type values', async () => {
    window.history.replaceState({}, '', '/logs?range=bogus&risk=xx&type=zzz');
    renderWithClient(<Logs />);
    await screen.findByText('Activity synced');

    expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    expect(selectWith(screen.getAllByRole('option', { name: 'Past week' })).value).toBe('day');
    expect(
      selectWith(screen.getAllByRole('option', { name: 'Past week' })).selectedOptions[0].text,
    ).toBe('Past day');
    expect(selectWith(screen.getAllByRole('option', { name: 'Medium' })).value).toBe('all');
    expect(selectWith(screen.getAllByRole('option', { name: 'System Login' })).value).toBe('');
  });
});

describe('Logs — date label (WEB-043)', () => {
  it("shows the first event's date in List view before any scrolling", async () => {
    window.history.replaceState({}, '', '/logs/list?range=week');
    renderWithClient(<Logs />);
    const label = DEFAULT_SAMPLE_LOGS[0].ts;
    await waitFor(() => {
      expect(document.querySelector('.logs-sticky-date')).toHaveTextContent(
        formatDayAndTime(label),
      );
    });
  });
});

describe('Logs — unwatched person (WEB-038)', () => {
  it('says the logs are unavailable and does not sync for someone the user does not monitor', async () => {
    window.history.replaceState({}, '', '/logs/nonexistent-id');
    renderWithClient(<Logs userId="nonexistent-id" />);

    expect(
      await screen.findByText(
        "This activity isn't available. You can only see activity for people you monitor.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Activity synced')).not.toBeInTheDocument();
    expect(screen.queryByText('No activity found.')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Past week' })).not.toBeInTheDocument();
    expect(cacheQueryCalls).not.toHaveBeenCalled();
  });

  it("still shows a watched person's activity", async () => {
    renderWithClient(<Logs userId={TEST_WATCHING.user.id} />);
    expect(
      await screen.findByRole('heading', { name: `${TEST_WATCHING.user.name}'s activity` }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/aren't available/)).not.toBeInTheDocument();
  });
});

describe('Logs — exact wording (WEB-038, WEB-039, WEB-043)', () => {
  it('shows the filter labels, view switcher and edit button text exactly', async () => {
    renderWithClient(<Logs />);

    expect((await screen.findAllByText('Date range', { exact: true })).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Device', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Concern', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Type', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Show skipped screenshots', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Edit filters', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('List', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Gallery', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('All devices', { exact: true }).length).toBeGreaterThan(0);
  });
});
