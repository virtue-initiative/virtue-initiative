import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/preact';
import { NotFound } from './_404';

describe('Page not found — exact wording (WEB-070)', () => {
  it('says exactly this and offers the dashboard and Settings (WEB-070)', () => {
    render(<NotFound />);

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Sorry, we couldn't find the page you were looking for. It may have been moved or deleted.",
        { exact: true },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to dashboard' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });
});
