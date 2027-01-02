import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_LOCKED_PASSWORD, TEST_USER } from '../../mocks/fixtures';
import { renderWithClient, makeFakeSession } from '../../test-utils';
import { decryptForOwnKey, encryptForPublicKey, generateUserKeyPair } from '../../utils/api/crypto';
import { CheckIcon } from '../../components/icons';
import { Passwords } from './index';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;
const textEncoder = new TextEncoder();

describe('Passwords — list (WEB-054)', () => {
  it('shows "Passwords" page heading', async () => {
    renderWithClient(<Passwords />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^passwords$/i })).toBeInTheDocument();
    });
  });

  it('renders locked password labels once loaded', async () => {
    renderWithClient(<Passwords />);
    await waitFor(() => {
      expect(screen.getByText('Screen Time passcode')).toBeInTheDocument();
    });
  });

  it('shows "You have no locked passwords" once loaded with an empty list', async () => {
    server.use(http.get(`${BASE}/locked-password`, () => HttpResponse.json([])));

    renderWithClient(<Passwords />);

    await waitFor(() => {
      expect(screen.getByText('You have no locked passwords')).toBeInTheDocument();
    });
  });

  it('shows a Recently deleted section only when a deleted entry exists (WEB-057)', async () => {
    server.use(
      http.get(`${BASE}/locked-password`, () =>
        HttpResponse.json([{ ...TEST_LOCKED_PASSWORD, deleted_at: Date.now() }]),
      ),
    );

    renderWithClient(<Passwords />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /recently deleted/i })).toBeInTheDocument();
    });
  });
});

describe('Passwords — create (WEB-055)', () => {
  it('opens the Add password dialog', async () => {
    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    const addBtn = await screen.findByRole('button', { name: /add password/i });
    await user.click(addBtn);

    expect(screen.getByRole('heading', { name: /add a locked password/i })).toBeInTheDocument();
  });

  it('POSTs an encrypted value on submit', async () => {
    const { publicKey } = await generateUserKeyPair();
    server.use(
      http.get(`${BASE}/user`, () =>
        HttpResponse.json({ ...TEST_USER, pub_key: publicKey.toBase64() }),
      ),
    );
    let postBody: unknown;
    server.use(
      http.post(`${BASE}/locked-password`, async ({ request }) => {
        postBody = await request.json();
        return HttpResponse.json({ id: 'new-password-1' });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: /add password/i }));
    await user.type(screen.getByLabelText(/^name$/i), 'My secret');
    await user.type(screen.getByLabelText(/secret value/i), 'hunter2');
    const submitBtns = screen.getAllByRole('button', { name: /add password/i });
    await user.click(submitBtns[submitBtns.length - 1]);

    await waitFor(() => {
      expect(postBody).toMatchObject({ label: 'My secret' });
      expect(typeof (postBody as { wrapped_value: string }).wrapped_value).toBe('string');
    });
  });
});

describe('Passwords — suites (WEB-055, WEB-056)', () => {
  async function accountKeys() {
    const x25519 = await generateUserKeyPair();
    const xwing = await generateUserKeyPair('xwing');
    return { x25519, xwing };
  }

  it.each(['x25519', 'xwing'] as const)(
    'seals a new value for an account whose best key is %s (WEB-055)',
    async (suite) => {
      const keys = await accountKeys();
      server.use(
        http.get(`${BASE}/user`, () =>
          HttpResponse.json({
            ...TEST_USER,
            pub_key: keys.x25519.publicKey.toBase64(),
            ...(suite === 'xwing' ? { xwing_pub_key: keys.xwing.publicKey.toBase64() } : {}),
          }),
        ),
      );
      let postBody: { wrapped_value: string; suite: string } | undefined;
      server.use(
        http.post(`${BASE}/locked-password`, async ({ request }) => {
          postBody = (await request.json()) as typeof postBody;
          return HttpResponse.json({ id: 'new-password-1' });
        }),
      );

      const user = userEvent.setup();
      renderWithClient(<Passwords />);
      // The dialog needs the loaded user to know which key to seal for.
      await screen.findByText('Screen Time passcode');
      await user.click(screen.getByRole('button', { name: /add password/i }));
      await user.type(screen.getByLabelText(/^name$/i), 'My secret');
      await user.type(screen.getByLabelText(/secret value/i), 'hunter2');
      await user.click(screen.getAllByRole('button', { name: /add password/i }).slice(-1)[0]!);

      await waitFor(() => expect(postBody).toBeDefined());
      expect(postBody!.suite).toBe(suite);
      const opened = await decryptForOwnKey(
        keys[suite].privateKeyHandle,
        Uint8Array.fromBase64(postBody!.wrapped_value),
        suite,
      );
      expect(new TextDecoder().decode(opened)).toBe('hunter2');
    },
  );

  it.each(['x25519', 'xwing'] as const)(
    'reveals an entry sealed with %s using the private key for that suite (WEB-056)',
    async (suite) => {
      const keys = await accountKeys();
      const wrapped = await encryptForPublicKey(
        keys[suite].publicKey,
        textEncoder.encode('hunter2'),
      );
      server.use(
        http.post(`${BASE}/locked-password/:id/reveal`, () =>
          HttpResponse.json({ wrapped_value: wrapped.toBase64(), suite, accessed_at: Date.now() }),
        ),
      );

      const user = userEvent.setup();
      renderWithClient(
        <Passwords />,
        undefined,
        makeFakeSession({
          privateKey: keys.x25519.privateKeyHandle,
          xwingPrivateKey: keys.xwing.privateKeyHandle,
        }),
      );
      await user.click(await screen.findByRole('button', { name: /^reveal$/i }));
      await user.click(screen.getByRole('button', { name: /reveal anyway/i }));

      expect(await screen.findByText('hunter2')).toBeInTheDocument();
    },
  );
});

describe('Passwords — reveal (WEB-056)', () => {
  it('warns before the first reveal, then decrypts, displays and copies the value (WEB-056)', async () => {
    const { publicKey, privateKeyHandle } = await generateUserKeyPair();
    const wrapped = await encryptForPublicKey(publicKey, textEncoder.encode('hunter2'));

    server.use(
      http.get(`${BASE}/user`, () =>
        HttpResponse.json({ ...TEST_USER, pub_key: publicKey.toBase64() }),
      ),
    );
    server.use(
      http.post(`${BASE}/locked-password/:id/reveal`, () =>
        HttpResponse.json({ wrapped_value: wrapped.toBase64(), accessed_at: Date.now() }),
      ),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />, undefined, makeFakeSession({ privateKey: privateKeyHandle }));

    await user.click(await screen.findByRole('button', { name: /^reveal$/i }));
    expect(screen.getByRole('button', { name: /reveal anyway/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /reveal anyway/i }));

    await waitFor(() => {
      expect(screen.getByText('hunter2')).toBeInTheDocument();
    });

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });

    await user.click(screen.getByRole('button', { name: /copy to clipboard/i }));

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hunter2');
    });

    // The copy button shows a check mark (WEB-056).
    const path = () => screen.getByRole('button', { name: /copy to clipboard/i }).innerHTML;
    const { container } = render(<CheckIcon />);
    await waitFor(() => expect(path()).toBe(container.innerHTML));
  });

  it('reveals an already-accessed entry without a warning dialog', async () => {
    const { publicKey, privateKeyHandle } = await generateUserKeyPair();
    const wrapped = await encryptForPublicKey(publicKey, textEncoder.encode('hunter2'));

    server.use(
      http.get(`${BASE}/user`, () =>
        HttpResponse.json({ ...TEST_USER, pub_key: publicKey.toBase64() }),
      ),
    );
    server.use(
      http.get(`${BASE}/locked-password`, () =>
        HttpResponse.json([{ ...TEST_LOCKED_PASSWORD, accessed_at: Date.now() - 1000 }]),
      ),
    );
    server.use(
      http.post(`${BASE}/locked-password/:id/reveal`, () =>
        HttpResponse.json({ wrapped_value: wrapped.toBase64(), accessed_at: Date.now() - 1000 }),
      ),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />, undefined, makeFakeSession({ privateKey: privateKeyHandle }));

    await user.click(await screen.findByRole('button', { name: /^reveal$/i }));

    expect(screen.queryByRole('button', { name: /reveal anyway/i })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('hunter2')).toBeInTheDocument();
    });
  });
});

describe('Passwords — delete, restore, permanent delete (WEB-057, WEB-020)', () => {
  it('soft-deletes after confirmation', async () => {
    let deletedId: string | undefined;
    server.use(
      http.delete(`${BASE}/locked-password/:id`, ({ params }) => {
        deletedId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: /^delete$/i }));
    const confirmBtns = screen.getAllByRole('button', { name: /^delete$/i });
    await user.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(deletedId).toBe(TEST_LOCKED_PASSWORD.id);
    });
  });

  it('restores a deleted entry', async () => {
    server.use(
      http.get(`${BASE}/locked-password`, () =>
        HttpResponse.json([{ ...TEST_LOCKED_PASSWORD, deleted_at: Date.now() }]),
      ),
    );
    let restoredId: string | undefined;
    server.use(
      http.post(`${BASE}/locked-password/:id/restore`, ({ params }) => {
        restoredId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: /^restore$/i }));

    await waitFor(() => {
      expect(restoredId).toBe(TEST_LOCKED_PASSWORD.id);
    });
  });

  it('permanently deletes after confirmation', async () => {
    server.use(
      http.get(`${BASE}/locked-password`, () =>
        HttpResponse.json([{ ...TEST_LOCKED_PASSWORD, deleted_at: Date.now() }]),
      ),
    );
    let permanentlyDeletedId: string | undefined;
    server.use(
      http.delete(`${BASE}/locked-password/:id/permanent`, ({ params }) => {
        permanentlyDeletedId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: /delete permanently/i }));
    const confirmBtns = screen.getAllByRole('button', { name: /delete permanently/i });
    await user.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(permanentlyDeletedId).toBe(TEST_LOCKED_PASSWORD.id);
    });
  });
});

describe('Passwords — exact wording (WEB-054, WEB-055, WEB-056, WEB-057)', () => {
  it('shows the page intro, empty state and create dialog text as written', async () => {
    server.use(http.get(`${BASE}/locked-password`, () => HttpResponse.json([])));
    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: 'Add password' }));

    expect(
      screen.getByText(
        'This is a place to store secrets or passwords that you do not want to access, but might need to access in an emergency, such as a screen time password. You can reveal them at any time, but your partners will receive an email. Your partners can not see the secret themselves.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('You have no locked passwords')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add a locked password' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Add a secret that you do not want to access, like a Screen Time passcode. Revealing it will notify your partners.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('placeholder', 'Screen Time passcode');
    expect(screen.getByText('Secret value')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows the reveal and delete confirmation text as written', async () => {
    const user = userEvent.setup();
    renderWithClient(<Passwords />);

    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    expect(
      screen.getByRole('heading', { name: `Delete "${TEST_LOCKED_PASSWORD.label}"?` }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'It will be moved to Recently deleted for 7 days, where you can restore it or delete it permanently.',
      ),
    ).toBeInTheDocument();
  });
});
