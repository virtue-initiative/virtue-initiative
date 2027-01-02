import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { TEST_USER } from '../mocks/fixtures';
import { renderWithClient } from '../test-utils';
import { ClearCacheButton } from './ClearCacheButton';
import { PasswordField } from './PasswordField';
import { Sidebar } from './Sidebar';

describe('Sidebar — exact wording (WEB-003)', () => {
  it('shows the nav labels, menu labels and account actions in their exact words', async () => {
    const user = userEvent.setup();
    renderWithClient(<Sidebar />);
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    });

    for (const label of [
      'Your devices',
      'Partners',
      'Passwords',
      'Reports',
      'Activity',
      'My report',
      'My activity',
    ]) {
      expect(screen.getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(screen.getAllByText('The Virtue Initiative')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Open navigation menu' })).toBeInTheDocument();
    expect(document.querySelectorAll('[aria-label="Close navigation menu"]')).toHaveLength(2);

    await user.click(await screen.findByRole('button', { name: new RegExp(TEST_USER.name!) }));
    for (const label of ['Account settings', 'Help', 'Report an issue', 'Log out']) {
      expect(
        screen.getByText(label, { exact: true, selector: '.sidebar-nav-label' }),
      ).toBeInTheDocument();
    }
  });
});

describe('Report an issue — exact wording (WEB-064)', () => {
  it('shows the dialog headings, labels, hints and buttons in their exact words', async () => {
    const user = userEvent.setup();
    renderWithClient(<Sidebar />);
    await user.click(await screen.findByRole('button', { name: new RegExp(TEST_USER.name!) }));
    await user.click(screen.getByRole('button', { name: 'Report an issue' }));

    expect(screen.getByText('Report an issue', { selector: 'dialog *' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'If this is about your monitoring activity or screenshots, report it from the Virtue client app on that device instead. The device app can attach the relevant logs automatically.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('What went wrong?')).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText('Describe what happened and what you expected instead.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Contact email (optional)')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
    expect(
      screen.getByText(`Leave blank to use your account email (${TEST_USER.email}).`),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send report' })).toBeInTheDocument();
  });
});

describe('Password field — exact wording (WEB-021)', () => {
  it('names the show and hide toggle in its exact words', async () => {
    const user = userEvent.setup();
    render(<PasswordField label="Password" id="pw" />);
    const toggle = screen.getByRole('button', { name: 'Show password' });
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeInTheDocument();
  });
});

describe('Clear cache — exact wording (WEB-062)', () => {
  it('labels the button "Clear cache"', () => {
    render(<ClearCacheButton />);
    expect(screen.getByRole('button', { name: 'Clear cache' })).toBeInTheDocument();
  });
});
