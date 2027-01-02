import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { renderWithClient } from '../../test-utils';
import { TEST_DEVICES, TEST_WATCHING } from '../../mocks/fixtures';
import type { FeedLog } from '../Logs/types';
import { Report } from './index';

const queries: { startTime?: number; endTime?: number; userId: string }[] = [];
let SAMPLE_LOGS: FeedLog[] = [];

afterEach(() => {
  SAMPLE_LOGS = [];
  queries.length = 0;
  window.history.replaceState({}, '', window.location.pathname);
});

vi.mock('../../utils/cache/client', () => ({
  cacheClient: {
    setSession: vi.fn(),
    cacheQuery: (
      query: { startTime?: number; endTime?: number; userId: string },
      cb: (update: {
        logs: FeedLog[];
        replace: boolean;
        done: boolean;
        processed: number;
        total: number;
      }) => void,
    ) => {
      queries.push(query);
      Promise.resolve().then(() => {
        cb({ logs: SAMPLE_LOGS, replace: true, done: true, processed: 1, total: 1 });
      });
    },
    refetch: vi.fn(),
    clearCache: vi.fn().mockResolvedValue(undefined),
    getEventImage: vi.fn().mockResolvedValue(null),
  },
}));

function log(id: string, type: string, risk: number, data: FeedLog['data'] = {}): FeedLog {
  const ts = Date.now() - 60_000;
  return {
    id,
    device_id: TEST_DEVICES[0].id,
    ts,
    created_at: ts,
    type,
    data,
    risk,
  };
}

describe('Report', () => {
  it('summarizes flagged activity for today (WEB-047)', async () => {
    SAMPLE_LOGS = [
      log('stop', 'user_stop', 0.9),
      log('shot-1', 'screenshot', 0.95),
      log('shot-2', 'screenshot', 0.75),
      log('shot-3', 'screenshot', 0.5),
      log('shot-4', 'screenshot', 0),
    ];
    renderWithClient(<Report />);

    expect(await screen.findByRole('heading', { name: /^my report$/i, level: 1 })).toBeVisible();
    await waitFor(() => {
      expect(
        screen.getByText(/there was 1 high risk alert and 2 high risk screenshots today\./i),
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/you have 2 devices being monitored\./i)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'High risk alerts' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'High risk screenshots' })).toBeInTheDocument();
    expect(
      screen.getByText(/there was also 1 medium risk alert or screenshot\./i),
    ).toBeInTheDocument();
    expect(screen.getByText('Monitoring Stopped by User')).toBeInTheDocument();
  });

  it('says a report is unavailable for someone the user does not watch (WEB-045)', async () => {
    renderWithClient(<Report userId="not-a-watched-person" />);

    expect(
      await screen.findByText(
        "This report isn't available. You can only see reports for people you monitor.",
      ),
    ).toBeInTheDocument();
  });

  it('shows the exact wording of the fixed report text (WEB-045)', async () => {
    SAMPLE_LOGS = [log('stop', 'user_stop', 0.9)];
    renderWithClient(<Report />);

    expect(await screen.findByRole('heading', { name: 'My report', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Daily' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous day' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    expect(
      await screen.findByText(
        'Monitoring was turned off and has not been turned back on yet. Nothing is currently being recorded on this device.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('There were no medium risk alerts or screenshots.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'This report is sent to your accountability partner. If something shows up here, it can help to reach out to them first.',
      ),
    ).toBeInTheDocument();
  });

  it('shows an all-clear message when nothing was flagged (WEB-047)', async () => {
    SAMPLE_LOGS = [log('shot', 'screenshot', 0.1)];
    renderWithClient(<Report />);

    expect(await screen.findByText(/nothing concerning was flagged today\./i)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /risk/i })).not.toBeInTheDocument();
  });

  it('treats unchanged-screen skips as activity, not missing data (WEB-047)', async () => {
    SAMPLE_LOGS = [log('skip', 'screenshot_skipped', 0, { reason: 'static_screen' })];
    renderWithClient(<Report />);

    expect(await screen.findByText(/nothing concerning was flagged today\./i)).toBeInTheDocument();
    expect(screen.queryByText(/no screen activity was recorded/i)).not.toBeInTheDocument();
  });

  // A stretch that began the day before leaves only 0% entries (CORE-038).
  it('says how many screenshots an app blocked when nothing was flagged (WEB-047)', async () => {
    SAMPLE_LOGS = [log('p1', 'protected_screen', 0), log('p2', 'protected_screen', 0)];
    renderWithClient(<Report />);

    expect(await screen.findByText(/an app blocked 2 screenshots\./i)).toBeInTheDocument();
    expect(screen.queryByText(/no screen activity was recorded/i)).not.toBeInTheDocument();
  });

  it('explains a protected screen without blaming anyone (WEB-048)', async () => {
    SAMPLE_LOGS = [log('p', 'protected_screen', 0.9)];
    renderWithClient(<Report />);

    expect(await screen.findByText('Protected Screen')).toBeInTheDocument();
    expect(
      screen.getByText(
        'A web browser prevented a screenshot from being taken. Incognito and private browsing mode block screenshots, as well as some password and payment screens.',
      ),
    ).toBeInTheDocument();
  });

  it('says there is no data, without an all-clear, when nothing was captured (WEB-047)', async () => {
    SAMPLE_LOGS = [log('locked', 'screenshot_skipped', 0, { reason: 'locked_or_screensaver' })];
    renderWithClient(<Report userId={TEST_WATCHING.user.id} />);

    expect(await screen.findByText(/no screen activity recorded today\./i)).toBeInTheDocument();
    expect(screen.queryByText(/reach out and ask/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/nothing concerning was flagged/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/note of encouragement/i)).not.toBeInTheDocument();
  });

  it('leaves the incomplete note off a partner report (WEB-046)', async () => {
    SAMPLE_LOGS = [log('shot', 'screenshot', 0.1)];
    renderWithClient(<Report userId={TEST_WATCHING.user.id} />);

    await screen.findByRole('heading', { name: `${TEST_WATCHING.user.name}'s report` });
    expect(screen.queryByText(/report is incomplete/i)).not.toBeInTheDocument();
  });

  it('names the watched person on their report (WEB-045)', async () => {
    renderWithClient(<Report userId={TEST_WATCHING.user.id} />);
    expect(
      await screen.findByRole('heading', { name: `${TEST_WATCHING.user.name}'s report` }),
    ).toBeInTheDocument();
  });

  it('refuses a report for someone the viewer does not monitor (WEB-045)', async () => {
    renderWithClient(<Report userId="stranger" />);
    expect(await screen.findByText(/this report isn't available\./i)).toBeInTheDocument();
  });

  it('says exactly these sentences with counts and names (WEB-046, WEB-047)', async () => {
    SAMPLE_LOGS = [log('p1', 'protected_screen', 0), log('shot', 'screenshot', 0.1)];
    const { container } = renderWithClient(<Report />);
    const text = () => container.textContent ?? '';

    await waitFor(() =>
      expect(text()).toContain('1 screenshot was captured, and none of them looked risky.'),
    );
    expect(text()).toContain('An app blocked 1 screenshot.');
    await waitFor(() => expect(text()).toContain('You have 2 devices being monitored.'));
    expect(container.querySelector('.report-syncing')?.textContent).toBe(
      "Note: today's report is incomplete. If your partner reached out about something, it is likely about yesterday's report.",
    );
    expect(screen.getByRole('link', { name: "yesterday's report" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }));
    expect(container.querySelector('.report-syncing')?.textContent).toBe(
      "Note: this week's report is incomplete. If your partner reached out about something, it is likely about last week's report.",
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(
      /^Activity report for the week of [A-Z][a-z]+ \d+(st|nd|rd|th), \d{4}$/,
    );
  });

  it('says exactly this about a watched person and their screenshots (WEB-045, WEB-047)', async () => {
    SAMPLE_LOGS = [log('s1', 'screenshot', 0.1), log('s2', 'screenshot', 0.1)];
    const { container } = renderWithClient(<Report userId={TEST_WATCHING.user.id} />);
    const first = TEST_WATCHING.user.name!.split(' ')[0];

    await waitFor(() =>
      expect(container.textContent).toContain(
        '2 screenshots were captured, and none of them looked risky.',
      ),
    );
    await waitFor(() =>
      expect(container.textContent).toContain(`${first} has no devices being monitored.`),
    );
    expect(screen.getByRole('button', { name: /^Choose a date \(showing .+\)$/ })).toBeVisible();
  });

  it('widens the query to seven days for the weekly view (WEB-046)', async () => {
    renderWithClient(<Report />);
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    const daily = queries[queries.length - 1];

    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }));
    await waitFor(() => {
      const weekly = queries[queries.length - 1];
      expect(weekly.endTime).toBe(daily.endTime);
      expect(weekly.startTime).toBe(
        new Date(daily.startTime!).setDate(new Date(daily.startTime!).getDate() - 6),
      );
    });
    expect(screen.getByRole('heading', { name: /activity report for the week of/i })).toBeVisible();
  });

  it('jumps to a date chosen in the date picker (WEB-046)', async () => {
    const { container } = renderWithClient(<Report />);
    await screen.findByRole('button', { name: /choose a date/i });

    const input = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    fireEvent.change(input, { target: { value: '2026-03-14' } });

    expect(
      await screen.findByRole('heading', { name: 'March 14th, 2026 activity report' }),
    ).toBeVisible();
    await waitFor(() => {
      expect(queries[queries.length - 1].startTime).toBe(new Date(2026, 2, 14).getTime());
    });
  });

  it.each(['2026-02-30', '2026-13-01', '2026-00-10', '2026-02-29'])(
    'treats the nonexistent date %s as today (WEB-046)',
    async (bad) => {
      window.history.replaceState({}, '', `/report?date=${bad}`);
      renderWithClient(<Report />);
      await screen.findByRole('heading', { name: /^my report$/i, level: 1 });
      await waitFor(() => expect(queries.length).toBeGreaterThan(0));
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      expect(queries[queries.length - 1].startTime).toBe(startOfToday.getTime());
    },
  );
});
