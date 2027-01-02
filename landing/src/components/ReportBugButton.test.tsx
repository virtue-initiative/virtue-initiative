// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReportBugButton } from './ReportBugButton';

const WARNING = "We won't be able to reply to you without your email address.";
const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  fetchMock.mockClear();
  vi.unstubAllGlobals();
});

function fill(email: string) {
  render(<ReportBugButton />);
  fireEvent.click(screen.getByRole('button', { name: 'Report an issue' }));
  fireEvent.input(screen.getByPlaceholderText(/Describe what happened/), {
    target: { value: 'It broke.' },
  });
  fireEvent.input(screen.getByPlaceholderText('you@example.com'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
}

const sentMetadata = () =>
  JSON.parse((fetchMock.mock.calls[0][1].body as FormData).get('metadata') as string);

describe('report an issue without an email (LAND-011)', () => {
  it('warns instead of sending, and "Add email" returns to the kept form', async () => {
    fill('');
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('you@example.com').closest('form')?.style.display).toBe(
      'none',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add email' }));
    const email = screen.getByPlaceholderText('you@example.com');
    await waitFor(() => expect(document.activeElement).toBe(email));
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(
      (screen.getByPlaceholderText(/Describe what happened/) as HTMLTextAreaElement).value,
    ).toBe('It broke.');
  });

  it('sends on "Send anyway"', async () => {
    fill('');
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await screen.findByText(/Thanks for the report/);
    expect(sentMetadata().contact_email).toBeUndefined();
  });

  it('sends at once with an email', async () => {
    fill('sam@example.org');
    await screen.findByText(/Thanks for the report/);
    expect(sentMetadata().contact_email).toBe('sam@example.org');
  });
});
