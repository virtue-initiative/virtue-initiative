import { genericError } from '../../utils/errors';
import { useMemo, useRef, useState } from 'preact/hooks';
import { useSingleFlight } from '../../hooks/usePromise';
import {
  LockedPassword,
  describeError,
  useAPIContext,
  usePasswords,
  useUser,
} from '../../utils/api';
import { decryptForOwnKey, encryptForPublicKey } from '../../utils/api/crypto';
import { PageHeading } from '../../components/PageHeading';
import { CheckIcon, DocumentDuplicateIcon, LockIcon } from '../../components/icons';
import { PasswordField } from '../../components/PasswordField';
import {
  Badge,
  Button,
  Card,
  CardActions,
  CardGrid,
  CardHeader,
  Dialog,
  DialogActions,
  DialogHeader,
  Field,
  IconButton,
  Input,
  useToast,
} from '@virtueinitiative/shared-web';
import { formatRelativeTimestamp } from '../../utils/time';
import { t } from '../../generated/text';
import './style.css';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function Passwords() {
  const { passwords, loaded } = usePasswords();

  const active = useMemo(() => passwords.filter((p) => p.deleted_at === null), [passwords]);
  const deleted = useMemo(() => passwords.filter((p) => p.deleted_at !== null), [passwords]);

  return (
    <div class="dashboard">
      <PageHeading icon={<LockIcon />} actions={<AddPasswordButton />}>
        {t('web.passwords.heading')}
      </PageHeading>
      <p class="invite-desc">{t('web.passwords.intro')}</p>
      {!loaded ? (
        <p class="loading">{t('web.passwords.loading')}</p>
      ) : active.length === 0 ? (
        <p class="empty">{t('web.passwords.empty')}</p>
      ) : (
        <CardGrid>
          {active.map((password) => (
            <PasswordCard key={password.id} password={password} />
          ))}
        </CardGrid>
      )}

      {deleted.length > 0 && (
        <section class="dashboard-section locked-passwords-deleted-section">
          <div class="dashboard-section-header">
            <h2>{t('web.passwords.recently_deleted')}</h2>
          </div>
          <CardGrid>
            {deleted.map((password) => (
              <DeletedPasswordCard key={password.id} password={password} />
            ))}
          </CardGrid>
        </section>
      )}
    </div>
  );
}

function AddPasswordButton() {
  const api = useAPIContext();
  const user = useUser();
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);

  function open() {
    setLabel('');
    setValue('');
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    if (!api || !user?.pub_key) {
      pushToast(genericError('PW-SAVE'), 'error');
      return;
    }

    // API-043: the X-Wing key when the account has one.
    const suite = user.xwing_pub_key ? 'xwing' : 'x25519';
    const pubKey = user.xwing_pub_key ?? user.pub_key;
    await once(async () => {
      setSaving(true);
      try {
        const wrapped = await encryptForPublicKey(
          Uint8Array.fromBase64(pubKey),
          textEncoder.encode(value),
        );
        await api.createPassword(label, wrapped.toBase64(), suite);
        close();
      } catch (err) {
        const message = describeError(err, t('web.passwords.error_create_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setSaving(false);
      }
    });
  }

  return (
    <>
      <Button variant="primary" type="button" onClick={open}>
        {t('web.common.add_password')}
      </Button>
      <Dialog dialogRef={dialogRef} busy={saving}>
        <DialogHeader>{t('web.passwords.add_title')}</DialogHeader>
        <p class="invite-desc">{t('web.passwords.add_desc')}</p>
        <form onSubmit={handleSubmit}>
          <Field label={t('web.passwords.field_name')} id="locked-password-label">
            <Input
              id="locked-password-label"
              type="text"
              value={label}
              onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
              placeholder={t('web.passwords.field_name_placeholder')}
              required
              autoFocus
              maxLength={100}
            />
          </Field>
          <PasswordField
            label={t('web.passwords.field_value')}
            id="locked-password-value"
            value={value}
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
            required
            maxLength={150}
          />
          <DialogActions>
            <Button variant="ghost" type="button" onClick={close} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={saving}>
              {saving ? t('web.common.saving') : t('web.common.add_password')}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}

function PasswordCard({ password }: { password: LockedPassword }) {
  const api = useAPIContext();
  const [revealedValue, setRevealedValue] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const confirmRevealRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  async function reveal() {
    if (!api?.session.privateKey) {
      pushToast(genericError('PW-OPEN'), 'error');
      return;
    }

    const { privateKey, xwingPrivateKey } = api.session;
    await once(async () => {
      setRevealing(true);
      try {
        const { wrapped_value, suite } = await api.revealPassword(password.id);
        const key = suite === 'xwing' ? xwingPrivateKey : privateKey;
        if (!key) throw new Error(genericError('PW-KEY'));
        const plainBytes = await decryptForOwnKey(key, Uint8Array.fromBase64(wrapped_value), suite);
        setRevealedValue(textDecoder.decode(plainBytes));
      } catch (err) {
        const message = describeError(err, t('web.passwords.error_reveal_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setRevealing(false);
      }
    });
  }

  function handleRevealClick() {
    if (password.accessed_at === null) {
      confirmRevealRef.current?.showModal();
      return;
    }
    reveal().catch(() => {});
  }

  async function handleCopy() {
    if (revealedValue === null) return;
    try {
      await navigator.clipboard.writeText(revealedValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      pushToast(t('web.passwords.copied'), 'success');
    } catch (err) {
      const message = describeError(err, t('web.passwords.error_copy_failed'));
      if (message) pushToast(message, 'error');
    }
  }

  async function handleDeleteConfirmed() {
    await once(async () => {
      setDeleting(true);
      try {
        await api?.removePassword(password.id);
        deleteDialogRef.current?.close();
      } catch (err) {
        const message = describeError(err, t('web.common.password_delete_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setDeleting(false);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <span class="vi-card__name">{password.label}</span>
        {password.accessed_at !== null && (
          <Badge variant="red">{t('web.passwords.accessed_badge')}</Badge>
        )}
      </CardHeader>
      <dl class="vi-card__meta">
        <dt>{t('web.passwords.added')}</dt>
        <dd>{formatRelativeTimestamp(password.created_at)}</dd>
        {password.accessed_at !== null && (
          <>
            <dt>{t('web.passwords.accessed')}</dt>
            <dd>{formatRelativeTimestamp(password.accessed_at)}</dd>
          </>
        )}
      </dl>
      {revealedValue !== null && (
        <p class="locked-password-value">
          <code>{revealedValue}</code>
          <IconButton
            aria-label={t('web.passwords.copy_label')}
            onClick={() => handleCopy().catch(() => {})}
          >
            {copied ? <CheckIcon /> : <DocumentDuplicateIcon />}
          </IconButton>
        </p>
      )}
      <CardActions>
        {revealedValue === null ? (
          <Button variant="primary" type="button" onClick={handleRevealClick} disabled={revealing}>
            {revealing ? t('web.passwords.revealing') : t('web.passwords.reveal')}
          </Button>
        ) : (
          <Button variant="ghost" type="button" onClick={() => setRevealedValue(null)}>
            {t('web.passwords.hide')}
          </Button>
        )}
        <Button
          variant="danger"
          type="button"
          onClick={() => deleteDialogRef.current?.showModal()}
          disabled={deleting}
        >
          {t('web.passwords.delete')}
        </Button>
      </CardActions>

      <Dialog dialogRef={confirmRevealRef} busy={revealing}>
        <DialogHeader>{t('web.passwords.reveal_title', { label: password.label })}</DialogHeader>
        <p class="invite-desc">{t('web.passwords.reveal_desc')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => confirmRevealRef.current?.close()}
            disabled={revealing}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => {
              confirmRevealRef.current?.close();
              reveal().catch(() => {});
            }}
            disabled={revealing}
          >
            {t('web.passwords.reveal_anyway')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog dialogRef={deleteDialogRef} busy={deleting}>
        <DialogHeader>{t('web.passwords.delete_title', { label: password.label })}</DialogHeader>
        <p class="invite-desc">{t('web.passwords.delete_desc')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => deleteDialogRef.current?.close()}
            disabled={deleting}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => handleDeleteConfirmed().catch(() => {})}
            disabled={deleting}
          >
            {deleting ? t('web.common.deleting') : t('web.passwords.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

function DeletedPasswordCard({ password }: { password: LockedPassword }) {
  const api = useAPIContext();
  const [restoring, setRestoring] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  async function handleRestore() {
    await once(async () => {
      setRestoring(true);
      try {
        await api?.restorePassword(password.id);
      } catch (err) {
        const message = describeError(err, t('web.passwords.error_restore_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setRestoring(false);
      }
    });
  }

  async function handlePermanentDeleteConfirmed() {
    await once(async () => {
      setDeleting(true);
      try {
        await api?.permanentlyDeletePassword(password.id);
        deleteDialogRef.current?.close();
      } catch (err) {
        const message = describeError(err, t('web.common.password_delete_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setDeleting(false);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <span class="vi-card__name">{password.label}</span>
      </CardHeader>
      <dl class="vi-card__meta">
        <dt>{t('web.passwords.deleted')}</dt>
        <dd>{formatRelativeTimestamp(password.deleted_at)}</dd>
      </dl>
      <CardActions>
        <Button
          variant="ghost"
          type="button"
          onClick={() => handleRestore().catch(() => {})}
          disabled={restoring || deleting}
        >
          {restoring ? t('web.passwords.restoring') : t('web.passwords.restore')}
        </Button>
        <Button
          variant="danger"
          type="button"
          onClick={() => deleteDialogRef.current?.showModal()}
          disabled={restoring || deleting}
        >
          {t('web.passwords.delete_permanently')}
        </Button>
      </CardActions>

      <Dialog dialogRef={deleteDialogRef} busy={deleting}>
        <DialogHeader>{t('web.passwords.permanent_title', { label: password.label })}</DialogHeader>
        <p class="invite-desc">{t('web.passwords.permanent_desc')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => deleteDialogRef.current?.close()}
            disabled={deleting}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => handlePermanentDeleteConfirmed().catch(() => {})}
            disabled={deleting}
          >
            {deleting ? t('web.common.deleting') : t('web.passwords.delete_permanently')}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
