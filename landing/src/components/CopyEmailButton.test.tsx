// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyEmailButton } from './CopyEmailButton';

const EMAIL = 'help@virtueinitiative.org';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
}

describe('help contact copy button (LAND-013)', () => {
  it('copies the address and reads "Copied." for a few seconds', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    stubClipboard(writeText);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<CopyEmailButton email={EMAIL} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy email address' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied.' })).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(EMAIL);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByRole('button', { name: 'Copy email address' })).toBeTruthy();
  });

  it('names the address when the copy fails', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    render(<CopyEmailButton email={EMAIL} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy email address' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: `Couldn't copy. The address is ${EMAIL}.` }),
      ).toBeTruthy(),
    );
  });
});
