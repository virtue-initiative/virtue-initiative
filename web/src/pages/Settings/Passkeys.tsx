import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Alert,
  Button,
  Card,
  Dialog,
  DialogActions,
  DialogHeader,
  Field,
  Input,
} from '@virtueinitiative/shared-web';
import { describeError, type APIClient, type User } from '../../utils/api';
import type { Passkey } from '../../utils/api/api';
import { PasswordField } from '../../components/PasswordField';
import { usePromise } from '../../hooks/usePromise';
import {
  PasskeyAlreadyAdded,
  PasskeyCancelled,
  PasskeyWithoutPrf,
  passkeySupport,
} from '../../utils/passkey';
import { formatDate } from '../../utils/time';

/** WEB-078: the account's passkeys, and adding, renaming and removing them. */
export function PasskeysSection({ user, api }: { user: User; api: APIClient | null }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [status, setStatus] = useState<{ message: string; isError: boolean } | null>(null);
  const [adding, setAdding] = usePromise();
  const [currentPassword, setCurrentPassword] = useState('');
  // The password fields exist only while the dialog is open, so the page has one of each.
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [newName, setNewName] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameSaving, setRenameSave] = usePromise();
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removePending, setRemoveRun] = usePromise();
  const addDialogRef = useRef<HTMLDialogElement>(null);
  const renameDialogRef = useRef<HTMLDialogElement>(null);
  const removeDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    let cancelled = false;
    void passkeySupport().then((support) => {
      if (!cancelled) setSupported(support !== 'no');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const onlyWayIn = !user.has_password && user.passkeys.length === 1;

  function add(password: string | null) {
    if (!api) return;
    setStatus(null);
    setAdding(() =>
      api
        .addPasskey(password)
        .then(() => {
          addDialogRef.current?.close();
          setCurrentPassword('');
          setStatus({ message: 'Your passkey was added.', isError: false });
        })
        .catch((err: unknown) => {
          if (err instanceof PasskeyCancelled) return;
          const message =
            err instanceof PasskeyWithoutPrf
              ? "This passkey can't unlock your account, so it was not added."
              : err instanceof PasskeyAlreadyAdded
                ? 'This passkey is already on your account.'
                : describeError(err, 'Failed to add the passkey');
          addDialogRef.current?.close();
          setStatus({ message, isError: true });
        }),
    );
  }

  function openAdd() {
    if (user.has_password) {
      setCurrentPassword('');
      setStatus(null);
      setAddOpen(true);
      addDialogRef.current?.showModal();
    } else {
      add(null);
    }
  }

  function openRename(passkey: Passkey) {
    setRenaming(passkey);
    setNewName(passkey.name);
    setRenameError(null);
    renameDialogRef.current?.showModal();
  }

  function rename(e: Event) {
    e.preventDefault();
    if (!api || !renaming) return;
    const name = newName.trim();
    if (!name) {
      setRenameError('Enter a name.');
      return;
    }
    setRenameSave(() =>
      api
        .renamePasskey(renaming.id, name)
        .then(() => renameDialogRef.current?.close())
        .catch((err: unknown) => setRenameError(describeError(err, 'Failed to rename'))),
    );
  }

  function openRemove(passkey: Passkey) {
    setRemoving(passkey);
    setRemoveError(null);
    removeDialogRef.current?.showModal();
  }

  function remove() {
    if (!api || !removing) return;
    setRemoveRun(() =>
      api
        .deletePasskey(removing)
        .then(() => {
          removeDialogRef.current?.close();
          setStatus({ message: 'The passkey was removed.', isError: false });
        })
        .catch((err: unknown) => setRemoveError(describeError(err, 'Failed to remove'))),
    );
  }

  return (
    <Card class="settings-section">
      <h2>Passkeys</h2>
      <p class="hint-text settings-section-hint">
        A passkey logs you in and unlocks your logs without a password. Your phone, computer or
        password manager keeps it.
      </p>

      {user.passkeys.length === 0 ? (
        <p class="hint-text">You have no passkeys.</p>
      ) : (
        <ul class="passkey-list">
          {user.passkeys.map((passkey) => (
            <li class="passkey-item" key={passkey.id}>
              <div class="passkey-details">
                <strong>{passkey.name}</strong>
                <span class="hint-text">
                  Added {formatDate(passkey.created_at)}.{' '}
                  {passkey.last_used_at
                    ? `Last used ${formatDate(passkey.last_used_at)}.`
                    : 'Never used.'}
                  {passkey.backed_up ? ' Synced.' : ''}
                </span>
              </div>
              <div class="passkey-actions">
                <Button variant="ghost" type="button" onClick={() => openRename(passkey)}>
                  Rename
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => openRemove(passkey)}
                  disabled={onlyWayIn}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {onlyWayIn && (
        <p class="hint-text">
          This passkey is the only way into your account. Add a password or another passkey before
          you remove it.
        </p>
      )}

      {status && <Alert variant={status.isError ? 'error' : 'success'}>{status.message}</Alert>}

      <div>
        <Button
          variant="outline"
          type="button"
          onClick={openAdd}
          disabled={!api || adding || supported !== true}
        >
          {adding ? 'Adding passkey…' : 'Add a passkey'}
        </Button>
      </div>
      {supported === false && (
        <p class="hint-text">
          This browser can't make a passkey that unlocks your account. Try another browser, or your
          phone.
        </p>
      )}

      <Dialog
        dialogRef={addDialogRef}
        class="settings-dialog"
        busy={adding}
        onClose={() => setAddOpen(false)}
      >
        <DialogHeader>Add a passkey</DialogHeader>
        {addOpen && (
          <form
            class="settings-form"
            onSubmit={(e) => {
              e.preventDefault();
              add(currentPassword);
            }}
          >
            <p class="hint-text">Enter your password to add a passkey to your account.</p>
            <input type="email" value={user.email} autoComplete="username" readOnly hidden />
            <PasswordField
              label="Current password"
              id="passkey-current-password"
              name="current-password"
              value={currentPassword}
              onInput={(e) => setCurrentPassword((e.target as HTMLInputElement).value)}
              autoComplete="current-password"
              required
              disabled={adding}
            />
            <DialogActions>
              <Button
                variant="ghost"
                type="button"
                onClick={() => addDialogRef.current?.close()}
                disabled={adding}
              >
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={adding || !currentPassword}>
                {adding ? 'Adding passkey…' : 'Continue'}
              </Button>
            </DialogActions>
          </form>
        )}
      </Dialog>

      <Dialog dialogRef={renameDialogRef} class="settings-dialog" busy={renameSaving}>
        <DialogHeader>Rename passkey</DialogHeader>
        <form class="settings-form" onSubmit={rename}>
          <Field label="Name" id="passkey-name">
            <Input
              id="passkey-name"
              value={newName}
              maxLength={100}
              onInput={(e) => {
                setNewName((e.target as HTMLInputElement).value);
                setRenameError(null);
              }}
              required
              disabled={renameSaving}
            />
          </Field>
          {renameError && <Alert variant="error">{renameError}</Alert>}
          <DialogActions>
            <Button
              variant="ghost"
              type="button"
              onClick={() => renameDialogRef.current?.close()}
              disabled={renameSaving}
            >
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={renameSaving}>
              {renameSaving ? 'Saving…' : 'Save'}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      <Dialog dialogRef={removeDialogRef} class="settings-dialog" busy={removePending}>
        <DialogHeader>Remove passkey</DialogHeader>
        <p class="invite-desc">
          Remove <strong>{removing?.name}</strong>? You won't be able to log in with it any more.
          Other browsers signed in to your account are logged out.
          {removing && removing.credential_id === api?.passkeyCredentialId && (
            <> This browser logged in with it, so you will be logged out here too.</>
          )}
        </p>
        {removeError && <Alert variant="error">{removeError}</Alert>}
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => removeDialogRef.current?.close()}
            disabled={removePending}
          >
            Cancel
          </Button>
          <Button variant="danger" type="button" onClick={remove} disabled={removePending}>
            {removePending ? 'Removing…' : 'Remove passkey'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
