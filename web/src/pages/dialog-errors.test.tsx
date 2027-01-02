import { screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { useToast } from '@virtueinitiative/shared-web';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import type { h } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '../mocks/server';
import { TEST_LOCKED_PASSWORD, TEST_USER } from '../mocks/fixtures';
import { renderWithClient } from '../test-utils';
import { ReportBugDialog } from '../components/ReportBugDialog';
import { generateUserKeyPair } from '../utils/api/crypto';
import { Admin } from './Admin';
import { Devices } from './Devices';
import { Partners } from './Partners';
import { Passwords } from './Passwords';
import { Settings } from './Settings';
import { initToast } from '../utils/toast';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;
const OFFLINE = "Error: Couldn't connect to the network. Try reloading.";

type User = ReturnType<typeof userEvent.setup>;

const refused = () => HttpResponse.json({ error: 'No can do.' }, { status: 400 });
const offline = () => HttpResponse.error();

const button = (scope: HTMLElement, name: string) => within(scope).getByRole('button', { name });
const dialogTitled = (title: string | RegExp) =>
  screen.getByRole('heading', { name: title }).closest('dialog')!;

/** Clicks the first button on the page with this name, once it has loaded. */
async function press(user: User, name: string) {
  await user.click((await screen.findAllByRole('button', { name }))[0]);
}

function ReportIssue() {
  const ref = { current: null as HTMLDialogElement | null };
  return (
    <>
      <button type="button" onClick={() => ref.current?.showModal()}>
        Open report
      </button>
      <ReportBugDialog dialogRef={ref} />
    </>
  );
}

// The app hands its toasts to the request code this way, for the network toast.
function ToastBridge() {
  initToast(useToast().push);
  return null;
}

// The network toast is not repeated within 3 seconds, so each case gets a later clock.
let clock = Date.now();

type Case = {
  name: string;
  page: () => h.JSX.Element;
  request: ReturnType<typeof http.get>;
  message?: string;
  before?: () => Promise<void>;
  /** Opens the dialog, submits it, and returns it. */
  submit: (user: User) => Promise<HTMLElement>;
};

async function saveDevice(user: User) {
  await press(user, 'Edit');
  const dialog = dialogTitled('Edit device');
  await user.clear(within(dialog).getByLabelText('Name'));
  await user.type(within(dialog).getByLabelText('Name'), 'Renamed');
  await user.click(button(dialog, 'Save'));
  return dialog;
}

const cases: Case[] = [
  {
    name: 'saving a device',
    page: () => <Devices />,
    request: http.patch(`${BASE}/device/:id`, refused),
    submit: saveDevice,
  },
  {
    name: 'saving a device with no network',
    page: () => <Devices />,
    request: http.patch(`${BASE}/device/:id`, offline),
    message: OFFLINE,
    submit: saveDevice,
  },
  {
    name: 'deleting a device',
    page: () => <Devices />,
    request: http.delete(`${BASE}/device/:id`, refused),
    submit: async (user) => {
      await press(user, 'Edit');
      await user.click(button(dialogTitled('Edit device'), 'Delete device permanently'));
      const dialog = dialogTitled('Delete device');
      await user.click(button(dialog, 'Delete device'));
      return dialog;
    },
  },
  {
    name: 'adding a locked password',
    page: () => <Passwords />,
    request: http.post(`${BASE}/locked-password`, refused),
    // The account needs a key before the page loads, to encrypt the new secret to.
    before: async () => {
      const { publicKey } = await generateUserKeyPair();
      server.use(
        http.get(`${BASE}/user`, () =>
          HttpResponse.json({ ...TEST_USER, pub_key: publicKey.toBase64() }),
        ),
      );
    },
    submit: async (user) => {
      await screen.findByText(TEST_LOCKED_PASSWORD.label);
      await press(user, 'Add password');
      const dialog = dialogTitled('Add a locked password');
      await user.type(within(dialog).getByLabelText('Name'), 'My secret');
      await user.type(within(dialog).getByLabelText('Secret value'), 'hunter2');
      await user.click(button(dialog, 'Add password'));
      return dialog;
    },
  },
  {
    name: 'deleting a locked password',
    page: () => <Passwords />,
    request: http.delete(`${BASE}/locked-password/:id`, refused),
    submit: async (user) => {
      await press(user, 'Delete');
      const dialog = dialogTitled(`Delete "${TEST_LOCKED_PASSWORD.label}"?`);
      await user.click(button(dialog, 'Delete'));
      return dialog;
    },
  },
  {
    name: 'deleting a locked password permanently',
    page: () => <Passwords />,
    request: http.delete(`${BASE}/locked-password/:id/permanent`, refused),
    submit: async (user) => {
      server.use(
        http.get(`${BASE}/locked-password`, () =>
          HttpResponse.json([{ ...TEST_LOCKED_PASSWORD, deleted_at: Date.now() }]),
        ),
      );
      await press(user, 'Delete permanently');
      const dialog = dialogTitled(`Delete "${TEST_LOCKED_PASSWORD.label}" permanently?`);
      await user.click(button(dialog, 'Delete permanently'));
      return dialog;
    },
  },
  {
    name: 'reporting an issue',
    page: () => <ReportIssue />,
    request: http.post(`${BASE}/bug-report`, refused),
    submit: async (user) => {
      await press(user, 'Open report');
      const dialog = dialogTitled('Report an issue');
      await user.type(within(dialog).getByPlaceholderText(/describe what happened/i), 'It broke.');
      await user.click(button(dialog, 'Send report'));
      return dialog;
    },
  },
  {
    name: 'editing an announcement',
    page: () => <Admin />,
    request: http.put(`${BASE}/admin/announcements/:id`, refused),
    submit: async (user) => {
      await press(user, 'Edit');
      const dialog = dialogTitled('Edit announcement');
      await user.click(button(dialog, 'Save changes'));
      return dialog;
    },
  },
  {
    name: 'deleting an announcement',
    page: () => <Admin />,
    request: http.delete(`${BASE}/admin/announcements/:id`, refused),
    submit: async (user) => {
      await press(user, 'Delete');
      const dialog = dialogTitled('Delete announcement');
      await user.click(button(dialog, 'Delete announcement'));
      return dialog;
    },
  },
  {
    name: 'deleting a feature flag',
    page: () => <Admin />,
    request: http.delete(`${BASE}/admin/flags/:key`, refused),
    submit: async (user) => {
      await press(user, 'Delete flag');
      const dialog = dialogTitled('Delete flag');
      await user.click(button(dialog, 'Delete flag'));
      return dialog;
    },
  },
  {
    name: 'inviting a partner with no network',
    page: () => <Partners />,
    request: http.post(`${BASE}/partner`, offline),
    message: OFFLINE,
    submit: async (user) => {
      await press(user, 'Invite partner');
      const dialog = dialogTitled('Invite a partner');
      await user.type(
        within(dialog).getByPlaceholderText('partner@example.com'),
        'new@example.com',
      );
      await user.click(button(dialog, 'Send invite'));
      return dialog;
    },
  },
  {
    name: 'deleting the account with no network',
    page: () => <Settings />,
    request: http.delete(`${BASE}/user`, offline),
    message: OFFLINE,
    submit: async (user) => {
      await press(user, 'Delete account');
      const dialog = dialogTitled('Delete account');
      await user.type(within(dialog).getByPlaceholderText(TEST_USER.email), TEST_USER.email);
      await user.click(button(dialog, 'Delete account'));
      return dialog;
    },
  },
];

describe('A failed action in a dialog shows a toast above it (WEB-010, WEB-037)', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(cases)('$name (WEB-010)', async ({ page, request, message, before, submit }) => {
    server.use(request);
    await before?.();
    const user = userEvent.setup();
    vi.spyOn(Date, 'now').mockReturnValue((clock += 10_000));
    const Page = page;
    renderWithClient(
      <>
        <ToastBridge />
        <Page />
      </>,
    );

    const dialog = await submit(user);

    // Only what is inside a modal dialog is on top of it and can be clicked.
    const toast = await within(dialog).findByText(message ?? 'No can do.');
    await user.click(
      within(toast.closest<HTMLElement>('.vi-toast') ?? dialog).getByRole('button', {
        name: 'Dismiss',
      }),
    );
    expect(dialog).toHaveAttribute('open');
  });
});
