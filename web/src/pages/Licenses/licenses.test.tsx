import { render, screen } from '@testing-library/preact';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server';
import { Licenses } from './index';

const NOTICES =
  'preact 10.29.8\nLicense: MIT\n\nMIT License\n\nCopyright (c) 2015-present Jason Miller\n';

describe('Third party licenses page (WEB-075)', () => {
  it('says what the notices are and shows the file as preformatted text', async () => {
    server.use(http.get('*/third-party-licenses.txt', () => HttpResponse.text(NOTICES)));
    render(<Licenses />);

    expect(screen.getByRole('heading', { level: 1, name: 'Third party licenses' })).toBeVisible();
    expect(screen.getByText(/these are their licenses/)).toBeVisible();
    const text = await screen.findByText(/Copyright \(c\) 2015-present Jason Miller/);
    expect(text.tagName).toBe('PRE');
    expect(text.textContent).toBe(NOTICES);
  });

  it('says it could not load the file and links to it', async () => {
    server.use(
      http.get('*/third-party-licenses.txt', () => new HttpResponse(null, { status: 404 })),
    );
    render(<Licenses />);

    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load the licenses.");
    expect(screen.getByRole('link', { name: 'the file' })).toHaveAttribute(
      'href',
      '/third-party-licenses.txt',
    );
  });

  it("does not show the app's own page as if it were the licenses", async () => {
    // A dev server answers an unknown path with index.html.
    server.use(
      http.get('*/third-party-licenses.txt', () =>
        HttpResponse.html('<!doctype html><title>Virtue</title>'),
      ),
    );
    render(<Licenses />);

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(document.querySelector('pre')).toBeNull();
  });
});
