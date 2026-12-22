import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { server } from '../../mocks/server';
import { TEST_USER } from '../../mocks/fixtures';
import { renderWithClient } from '../../test-utils';
import { LinkDevice } from './index';

const API = `http://localhost:8787/${CURRENT_API_VERSION}`;
const NOT_FOUND = 'This code is wrong or has expired. Start again on your device to get a new one.';

afterEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

function open(search = '') {
  window.history.replaceState({}, '', `/link${search}`);
  return renderWithClient(<LinkDevice />);
}

/** Counts approvals, and forgets the link after the first, as the server does (API-079). */
function mockLink() {
  const approvals: string[] = [];
  server.use(
    http.get(`${API}/device/link/:code`, () =>
      approvals.length
        ? HttpResponse.json({ code: 'link_not_found', error: NOT_FOUND }, { status: 404 })
        : HttpResponse.json({ name: 'Work Laptop', platform: 'windows', approved: false }),
    ),
    http.post(`${API}/device/link/:code/approve`, ({ params }) => {
      approvals.push(String(params.code));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return approvals;
}

describe('Sign in a device (WEB-076)', () => {
  it('names the device, platform and account, and approves only when told to (WEB-076)', async () => {
    const approvals = mockLink();
    open('?code=BCDF-GHJK');
    expect(await screen.findByRole('heading', { name: 'Sign in Work Laptop?' })).toBeVisible();
    expect(screen.getByText(/This Windows device/)).toHaveTextContent(TEST_USER.email);
    expect(screen.getByText(/Only continue if you have this device/)).toHaveTextContent(
      'Check that your device shows the code BCDF-GHJK.',
    );
    expect(approvals).toEqual([]);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign in this device' }));
    expect(
      await screen.findByText(
        'Work Laptop is signed in. Go back to Virtue on that device to finish setting it up.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Invite a partner' })).toBeEnabled();
    expect(approvals).toEqual(['BCDF-GHJK']);
  });

  it('keeps showing the result after a reload, when the server has forgotten the link (WEB-076)', async () => {
    mockLink();
    const { unmount } = open('?code=BCDF-GHJK');
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Sign in this device' }));
    await screen.findByText(/^Work Laptop is signed in\./);
    unmount();

    open('?code=BCDF-GHJK');
    expect(await screen.findByText(/^Work Laptop is signed in\./)).toBeVisible();
  });

  it('asks for a code when the link has none, and looks up what was typed (WEB-076)', async () => {
    mockLink();
    open();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Code'), ' bcdfghjk ');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Sign in Work Laptop?' })).toBeVisible();
    expect(window.location.search).toBe('?code=bcdfghjk');
    expect(screen.getByText('BCDF-GHJK')).toBeVisible();
  });

  it('says a wrong code is wrong and offers the field again (WEB-076)', async () => {
    server.use(
      http.get(`${API}/device/link/:code`, () =>
        HttpResponse.json({ code: 'link_not_found', error: NOT_FOUND }, { status: 404 }),
      ),
    );
    open('?code=BBBB-BBBB');
    expect(await screen.findByText(NOT_FOUND)).toBeVisible();
    expect(screen.getByLabelText('Code')).toBeEnabled();
  });
});
