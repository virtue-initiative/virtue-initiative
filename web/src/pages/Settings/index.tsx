import { useEffect, useRef, useState } from 'preact/hooks';
import { t, tx } from '../../generated/text';
import { User, useUser, useAPIContext, describeError } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { SettingsIcon } from '../../components/icons';
import { ClearCacheButton } from '../../components/ClearCacheButton';
import {
  Alert,
  Button,
  Card,
  Dialog,
  DialogActions,
  DialogHeader,
  Field,
  Input,
  Select,
  Switch,
} from '@virtueinitiative/shared-web';
import { dnsFilterDomainSchema } from '@virtueinitiative/shared-web/types';
import { usePromise } from '../../hooks/usePromise';
import { usePwnedPasswordCount } from '../../hooks/usePwnedPasswordCount';
import { PasswordField, PwnedPasswordWarning } from '../../components/PasswordField';
import { MIN_PASSWORD_LENGTH, passwordLengthError } from '../../utils/password-policy';
import './style.css';

export function Settings() {
  const api = useAPIContext();
  const user = useUser();

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [settingsStatus, setSettingsStatus] = useState<string | null>(null);
  const [settingsSaving, setSettingsSave] = usePromise();
  const [settingsShowSaved, setSettingsShowSaved] = useState(false);
  const [dnsOn, setDnsOn] = useState(false);
  const [dnsDomain, setDnsDomain] = useState('');
  const [dnsError, setDnsError] = useState<string | undefined>();
  const [dnsSaving, setDnsSave] = usePromise();
  const [dnsShowSaved, setDnsShowSaved] = useState(false);
  const [dnsOffSaved, setDnsOffSaved] = useState(false);
  const [dnsOffError, setDnsOffError] = useState<string | null>(null);
  const focusDnsField = useRef(false);
  const [emailStatus, setEmailStatus] = useState<string | null>(null);
  const [emailPassword, setEmailPassword] = useState('');
  const [emailSaving, setEmailSave] = usePromise();
  const [emailFrequency, setEmailFrequency] =
    useState<User['settings']['email_frequency']>('daily');
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('');
  const [deleteAccountStatus, setDeleteAccountStatus] = useState<string | null>(null);
  const [deleteAccountPending, setDeleteAccountSave] = usePromise();
  const [emailChangeVerificationTarget, setEmailChangeVerificationTarget] = useState<string>('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStatus, setPasswordStatus] = useState<string | null>(null);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [passwordSaving, setPasswordSave] = usePromise();
  const pwnedCount = usePwnedPasswordCount(newPassword, true);
  const emailChangeDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const dnsOffDialogRef = useRef<HTMLDialogElement>(null);
  const dnsChangeDialogRef = useRef<HTMLDialogElement>(null);
  const pendingDnsDomain = useRef('');

  useEffect(() => {
    if (!user) return;
    setEmail(user.email);
    setName(user.name ?? '');
    setEmailFrequency(user.settings.email_frequency ?? 'daily');
    setDnsDomain(user.dns_filter_domain ?? '');
    // A saved domain means the check is on. Keep an unsaved switch-on across refetches.
    setDnsOn((prev) => !!user.dns_filter_domain || prev);
  }, [user]);

  useEffect(() => {
    if (dnsOn && focusDnsField.current) {
      focusDnsField.current = false;
      document.getElementById('dns-check-domain')?.focus();
    }
  }, [dnsOn]);

  if (!user) return <p class="hint-text">{t('web.settings.loading')}</p>;

  const normalizedEmail = email.trim().toLowerCase();
  const trimmedName = name.trim();

  const hasNameChange = trimmedName.length > 0 && trimmedName !== (user.name ?? '');
  const hasEmailChanged = normalizedEmail !== user.email;
  const hasEmailFrequencyChanges = emailFrequency !== user.settings.email_frequency;
  const hasSettingsChanges = hasNameChange || hasEmailFrequencyChanges;
  // With nothing saved yet, Save stays available so an empty field can explain what is missing.
  const hasDnsDomainChange =
    !user.dns_filter_domain || dnsDomain.trim().toLowerCase() !== user.dns_filter_domain;

  const deleteConfirmationMatches =
    deleteConfirmEmail.trim().toLowerCase() === user.email.toLowerCase();

  function saveSettings(e: Event) {
    e.preventDefault();
    if (!api || !hasSettingsChanges) return;
    setSettingsStatus(null);
    const patch: Parameters<typeof api.updateSettings>[0] = {};
    if (hasNameChange) patch.name = trimmedName;
    if (hasEmailFrequencyChanges) patch.settings = { email_frequency: emailFrequency };
    setSettingsSave(() =>
      api
        .updateSettings(patch)
        .then(() => setSettingsShowSaved(true))
        .catch((err: unknown) => {
          setSettingsStatus(describeError(err, t('web.settings.save_failed')));
        }),
    );
  }

  // WEB-073: switching on only reveals the field. Nothing is sent until the user saves.
  // Switching off with a saved domain asks first and leaves the switch on until confirmed.
  function toggleDnsCheck(next: boolean) {
    setDnsOffSaved(false);
    setDnsOffError(null);
    setDnsError(undefined);
    setDnsShowSaved(false);
    if (next) {
      focusDnsField.current = true;
      setDnsOn(true);
      return;
    }
    if (api && user?.dns_filter_domain) {
      dnsOffDialogRef.current?.showModal();
      return;
    }
    setDnsOn(false);
    setDnsDomain('');
  }

  function confirmDnsOff() {
    dnsOffDialogRef.current?.close();
    const saved = user?.dns_filter_domain ?? '';
    setDnsOn(false);
    setDnsDomain('');
    if (!api || !saved) return;
    setDnsSave(() =>
      api
        .updateSettings({ dns_filter_domain: null })
        .then(() => setDnsOffSaved(true))
        .catch((err: unknown) => {
          setDnsOn(true);
          setDnsDomain(saved);
          setDnsOffError(describeError(err, t('web.settings.dns_off_failed')));
        }),
    );
  }

  // WEB-073: the domain must be valid. An empty field is an error, not "off".
  // Replacing a saved domain asks first, so the user can block the new one before it is checked.
  function saveDnsDomain(e: Event) {
    e.preventDefault();
    if (!api || !hasDnsDomainChange) return;
    const parsed = dnsFilterDomainSchema.safeParse(dnsDomain);
    if (!parsed.success) {
      setDnsError(parsed.error.issues[0]?.message ?? t('web.settings.dns_domain_invalid'));
      return;
    }
    setDnsError(undefined);
    pendingDnsDomain.current = parsed.data;
    if (user?.dns_filter_domain) {
      dnsChangeDialogRef.current?.showModal();
      return;
    }
    sendDnsDomain();
  }

  function sendDnsDomain() {
    if (!api) return;
    setDnsSave(() =>
      api
        .updateSettings({ dns_filter_domain: pendingDnsDomain.current })
        .then(() => setDnsShowSaved(true))
        .catch((err: unknown) => {
          setDnsError(describeError(err, t('web.settings.save_failed')) ?? undefined);
        }),
    );
  }

  function confirmDnsChange() {
    dnsChangeDialogRef.current?.close();
    sendDnsDomain();
  }

  function saveEmail(e: Event) {
    e.preventDefault();
    if (!api || !hasEmailChanged) return;
    setEmailStatus(null);
    setEmailSave(() =>
      api
        .changeEmail(normalizedEmail, emailPassword)
        .then((result) => {
          setEmailPassword('');
          if (result.email_bounced) {
            setEmailStatus(
              t('web.settings.email_bounced', { email: result.pending_email ?? normalizedEmail }),
            );
          } else if (result.email_verification_required) {
            setEmailChangeVerificationTarget(result.pending_email ?? normalizedEmail);
            emailChangeDialogRef.current?.showModal();
          } else {
            setSettingsShowSaved(true);
          }
        })
        .catch((err: unknown) => {
          setEmailStatus(describeError(err, t('web.settings.email_update_failed')));
        }),
    );
  }

  function onPasswordInput(setter: (value: string) => void) {
    return (e: Event) => {
      setter((e.target as HTMLInputElement).value);
      setPasswordStatus(null);
      setPasswordChanged(false);
    };
  }

  function changePassword(e: Event) {
    e.preventDefault();
    if (!api) return;
    setPasswordStatus(null);
    setPasswordChanged(false);
    const problem =
      newPassword !== confirmPassword
        ? t('web.settings.passwords_mismatch')
        : newPassword === currentPassword
          ? t('web.settings.password_same_as_current')
          : passwordLengthError(newPassword);
    if (problem) {
      setPasswordStatus(problem);
      return;
    }
    setPasswordSave(() =>
      api
        .changePassword(currentPassword, newPassword)
        .then(() => {
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
          setPasswordChanged(true);
        })
        .catch((err: unknown) => {
          setPasswordStatus(describeError(err, t('web.settings.password_change_failed')));
        }),
    );
  }

  function openDeleteDialog() {
    setDeleteConfirmEmail('');
    setDeleteAccountStatus(null);
    deleteDialogRef.current?.showModal();
  }

  function closeDeleteDialog() {
    if (deleteAccountPending) return;
    setDeleteConfirmEmail('');
    setDeleteAccountStatus(null);
    deleteDialogRef.current?.close();
  }

  function deleteAccountConfirmed() {
    if (!api || !deleteConfirmationMatches) return;
    setDeleteAccountStatus(null);
    setDeleteAccountSave(() =>
      api
        .deleteUser(user.email)
        .then(async () => {
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(
              'virtue_global_link_message',
              JSON.stringify({ message: t('web.settings.account_deleted'), isError: false }),
            );
          }
          deleteDialogRef.current?.close();
          await api.logout();
        })
        .catch((err: unknown) => {
          setDeleteAccountStatus(describeError(err, t('web.settings.account_delete_failed')));
        }),
    );
  }

  return (
    <div class="settings-page">
      <PageHeading icon={<SettingsIcon />}>{t('web.settings.heading')}</PageHeading>

      <Card class="settings-section">
        <form class="settings-form" onSubmit={saveSettings}>
          <Field label={t('web.settings.name_label')}>
            <Input
              type="text"
              value={name}
              onInput={(e) => {
                setName((e.target as HTMLInputElement).value);
                setSettingsStatus(null);
                setSettingsShowSaved(false);
              }}
              placeholder={t('web.settings.name_placeholder')}
              autoComplete="name"
            />
          </Field>
          <Field label={t('web.settings.frequency_label')}>
            <Select
              value={emailFrequency}
              onChange={(e) => {
                setEmailFrequency(
                  (e.target as HTMLSelectElement).value as User['settings']['email_frequency'],
                );
                setSettingsStatus(null);
                setSettingsShowSaved(false);
              }}
              disabled={settingsSaving}
            >
              <option value="none">{t('web.settings.frequency_none')}</option>
              <option value="alerts-only">{t('web.settings.frequency_alerts_only')}</option>
              <option value="daily">{t('web.settings.frequency_daily')}</option>
              <option value="weekly">{t('web.settings.frequency_weekly')}</option>
            </Select>
          </Field>
          {settingsStatus && <Alert variant="error">{settingsStatus}</Alert>}
          <Button
            variant="primary"
            type="submit"
            disabled={!api || settingsSaving || !hasSettingsChanges}
          >
            {settingsSaving
              ? t('web.settings.profile_saving')
              : settingsShowSaved
                ? t('web.settings.profile_saved')
                : t('web.settings.profile_save')}
          </Button>
        </form>
      </Card>

      <Card class="settings-section">
        <form class="settings-form" onSubmit={saveEmail}>
          <Field label={t('web.settings.email_label')}>
            <Input
              type="email"
              value={email}
              onInput={(e) => {
                setEmail((e.target as HTMLInputElement).value);
                setEmailStatus(null);
              }}
              placeholder={t('web.settings.email_placeholder')}
              autoComplete="email"
              required
            />
          </Field>
          {hasEmailChanged && (
            <PasswordField
              label={t('web.settings.email_current_password')}
              id="email-current-password"
              name="email-current-password"
              value={emailPassword}
              onInput={(e) => {
                setEmailPassword((e.target as HTMLInputElement).value);
                setEmailStatus(null);
              }}
              autoComplete="current-password"
              required
              disabled={emailSaving}
            />
          )}
          {emailStatus && <Alert variant="error">{emailStatus}</Alert>}
          <Button
            variant="primary"
            type="submit"
            disabled={!api || emailSaving || !hasEmailChanged || !emailPassword}
          >
            {emailSaving ? t('web.settings.email_sending') : t('web.settings.email_verify')}
          </Button>
        </form>

        <Dialog dialogRef={emailChangeDialogRef} class="settings-dialog">
          <DialogHeader>{t('web.settings.email_confirm_title')}</DialogHeader>
          <p class="invite-desc">
            {tx(
              'web.settings.email_confirm_body',
              { email: (words) => <strong>{words}</strong> },
              { email: emailChangeVerificationTarget || t('web.settings.email_confirm_fallback') },
            )}
          </p>
          <DialogActions>
            <Button
              variant="primary"
              type="button"
              onClick={() => emailChangeDialogRef.current?.close()}
            >
              {t('web.settings.email_confirm_ok')}
            </Button>
          </DialogActions>
        </Dialog>
      </Card>

      <Card class="settings-section">
        <h2>{t('web.settings.password_heading')}</h2>
        <p class="hint-text settings-section-hint">{t('web.settings.password_hint')}</p>
        <form class="settings-form" onSubmit={changePassword}>
          {/* Lets password managers attach the new password to the right account. */}
          <input type="email" value={user.email} autoComplete="username" readOnly hidden />
          <PasswordField
            label={t('web.settings.password_current')}
            id="current-password"
            name="current-password"
            value={currentPassword}
            onInput={onPasswordInput(setCurrentPassword)}
            autoComplete="current-password"
            required
            disabled={passwordSaving}
          />
          <PasswordField
            label={t('web.settings.password_new')}
            id="new-password"
            name="new-password"
            value={newPassword}
            onInput={onPasswordInput(setNewPassword)}
            autoComplete="new-password"
            required
            disabled={passwordSaving}
            helpText={t('web.settings.password_help', { min_length: MIN_PASSWORD_LENGTH })}
            error={
              newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH
                ? (passwordLengthError(newPassword) ?? undefined)
                : undefined
            }
          />
          <PwnedPasswordWarning count={pwnedCount} />
          <PasswordField
            label={t('web.settings.password_confirm')}
            id="confirm-new-password"
            name="confirm-new-password"
            value={confirmPassword}
            onInput={onPasswordInput(setConfirmPassword)}
            autoComplete="new-password"
            required
            disabled={passwordSaving}
          />
          {passwordStatus && <Alert variant="error">{passwordStatus}</Alert>}
          {passwordChanged && <Alert variant="success">{t('web.settings.password_changed')}</Alert>}
          <Button
            variant="primary"
            type="submit"
            disabled={
              !api || passwordSaving || !currentPassword || !newPassword || !confirmPassword
            }
          >
            {passwordSaving
              ? t('web.settings.password_changing')
              : t('web.settings.password_change')}
          </Button>
        </form>
      </Card>

      <Card class="settings-section">
        <h2>{t('web.settings.dns_heading')}</h2>
        <p class="hint-text settings-section-hint">{t('web.settings.dns_hint')}</p>
        <div class="settings-form">
          <Switch
            label={t('web.settings.dns_toggle')}
            checked={dnsOn}
            onChange={toggleDnsCheck}
            disabled={!api || dnsSaving}
          />
          {dnsOffSaved && (
            <p class="hint-text" role="status">
              {t('web.settings.dns_off_saved')}{' '}
            </p>
          )}
          {dnsOffError && <Alert variant="error">{dnsOffError}</Alert>}
        </div>
        {dnsOn && (
          <form class="settings-form" onSubmit={saveDnsDomain}>
            <Field
              label={t('web.settings.dns_domain_label')}
              id="dns-check-domain"
              error={dnsError}
            >
              <Input
                id="dns-check-domain"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellcheck={false}
                placeholder={t('web.settings.dns_domain_placeholder')}
                value={dnsDomain}
                error={!!dnsError}
                aria-invalid={dnsError ? true : undefined}
                onInput={(e) => {
                  setDnsDomain((e.target as HTMLInputElement).value);
                  setDnsError(undefined);
                  setDnsShowSaved(false);
                }}
                disabled={dnsSaving}
              />
            </Field>
            <Button
              variant="primary"
              type="submit"
              disabled={!api || dnsSaving || !hasDnsDomainChange}
            >
              {dnsSaving
                ? t('web.settings.dns_saving')
                : dnsShowSaved
                  ? t('web.settings.dns_saved')
                  : t('web.settings.dns_save')}
            </Button>
          </form>
        )}
        <Dialog dialogRef={dnsOffDialogRef} class="settings-dialog">
          <DialogHeader>{t('web.settings.dns_off_title')}</DialogHeader>
          <p class="invite-desc">{t('web.settings.dns_off_body')}</p>
          <DialogActions>
            <Button
              variant="ghost"
              type="button"
              autoFocus
              onClick={() => dnsOffDialogRef.current?.close()}
            >
              {t('web.settings.dns_keep_on')}
            </Button>
            <Button variant="danger" type="button" onClick={confirmDnsOff}>
              {t('web.settings.dns_turn_off')}{' '}
            </Button>
          </DialogActions>
        </Dialog>

        <Dialog dialogRef={dnsChangeDialogRef} class="settings-dialog">
          <DialogHeader>{t('web.settings.dns_change_title')}</DialogHeader>
          <p class="invite-desc">{t('web.settings.dns_change_body')}</p>
          <DialogActions>
            <Button
              variant="ghost"
              type="button"
              autoFocus
              onClick={() => dnsChangeDialogRef.current?.close()}
            >
              {t('web.settings.dns_change_cancel')}
            </Button>
            <Button variant="primary" type="button" onClick={confirmDnsChange}>
              {t('web.settings.dns_change_confirm')}
            </Button>
          </DialogActions>
        </Dialog>
      </Card>

      <Card class="settings-section">
        <h2>{t('web.settings.cache_heading')}</h2>
        <p class="hint-text settings-section-hint">{t('web.settings.cache_hint')}</p>
        <ClearCacheButton />
      </Card>

      <Card class="settings-section settings-danger-zone">
        <p class="hint-text settings-section-hint">{t('web.settings.delete_warning')}</p>
        <Button
          variant="danger"
          type="button"
          onClick={openDeleteDialog}
          disabled={deleteAccountPending}
        >
          {t('web.settings.delete_open')}
        </Button>
      </Card>

      <Dialog dialogRef={deleteDialogRef} class="settings-dialog" busy={deleteAccountPending}>
        <DialogHeader>{t('web.settings.delete_title')}</DialogHeader>
        <p class="invite-desc">
          {tx(
            'web.settings.delete_body',
            { email: (words) => <strong>{words}</strong> },
            { email: user.email },
          )}
        </p>
        <Field label={t('web.settings.delete_confirm_field')}>
          <Input
            type="email"
            value={deleteConfirmEmail}
            onInput={(e) => {
              setDeleteConfirmEmail((e.target as HTMLInputElement).value);
              setDeleteAccountStatus(null);
            }}
            placeholder={user.email}
            autoComplete="off"
            disabled={deleteAccountPending}
          />
        </Field>
        {deleteAccountStatus && <Alert variant="error">{deleteAccountStatus}</Alert>}
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={closeDeleteDialog}
            disabled={deleteAccountPending}
          >
            {t('web.settings.delete_cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={deleteAccountConfirmed}
            disabled={!deleteConfirmationMatches || deleteAccountPending}
          >
            {deleteAccountPending
              ? t('web.settings.delete_deleting')
              : t('web.settings.delete_confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}
