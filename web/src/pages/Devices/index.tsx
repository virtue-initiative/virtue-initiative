import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSingleFlight } from '../../hooks/usePromise';
import { useLocation } from 'preact-iso';
import { Device, describeError, useAPIContext, useDevices, useUser } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { DeviceStatusBadge } from '../../components/DeviceStatusBadge';
import { DevicesIcon } from '../../components/icons';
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
  DialogSecondaryActions,
  Field,
  Input,
  Switch,
  useToast,
} from '@virtueinitiative/shared-web';
import { formatRelativeTimestamp } from '../../utils/time';
import { LANDING_URL } from '../../utils/landing-url';
import { t, tx } from '../../generated/text';
import './style.css';

type DevicePatch = { name?: string; dns_filter_disabled?: boolean };

const DOWNLOAD_URL = `${LANDING_URL}/download`;

export function Devices() {
  const api = useAPIContext();
  const userId = api?.userId ?? null;
  const { devices, loaded } = useDevices();
  const accountDomain = useUser()?.dns_filter_domain ?? null;

  // The device cache otherwise lives for the whole session, so status and
  // last-upload times would go stale. Refetch on open; cached cards stay up.
  useEffect(() => {
    void api?.refreshDevices();
  }, [api]);

  const updateDevice = (id: string, patch: DevicePatch) =>
    api ? api.updateDevice(id, patch) : Promise.reject(new Error('Not signed in'));
  const removeDevice = (id: string) =>
    api ? api.removeDevice(id) : Promise.reject(new Error('Not signed in'));

  const ownDevices = useMemo(
    () => devices.filter((device) => device.owner === userId),
    [devices, userId],
  );

  return (
    <div class="dashboard">
      <PageHeading icon={<DevicesIcon />} actions={<AddDeviceButton />}>
        {t('web.devices.title')}
      </PageHeading>
      {!loaded ? (
        <p class="loading">{t('web.devices.loading')}</p>
      ) : ownDevices.length === 0 ? (
        <EmptyDevices />
      ) : (
        <CardGrid>
          {ownDevices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              accountDomain={accountDomain}
              onUpdateDevice={updateDevice}
              onRemoveDevice={removeDevice}
            />
          ))}
        </CardGrid>
      )}
    </div>
  );
}

function DeviceSetupSteps() {
  return (
    <>
      <ol class="device-setup-steps">
        <li>
          <span class="device-setup-step-label">{t('web.devices.setup_download_step')}</span>
          {t('web.devices.setup_download_desc')}
        </li>
        <li>
          <span class="device-setup-step-label">{t('web.devices.setup_install_step')}</span>
          {t('web.devices.setup_install_desc')}
        </li>
        <li>
          <span class="device-setup-step-label">{t('web.devices.setup_login_step')}</span>
          {t('web.devices.setup_login_desc')}
        </li>
      </ol>
      <p class="device-setup-note">{t('web.devices.setup_testflight_note')}</p>
    </>
  );
}

function EmptyDevices() {
  return (
    <section class="devices-empty" aria-labelledby="devices-empty-title">
      <span class="devices-empty-icon">
        <DevicesIcon />
      </span>
      <h2 id="devices-empty-title" class="devices-empty-title">
        {t('web.devices.empty_title')}
      </h2>
      <p class="devices-empty-desc">{t('web.devices.empty_desc')}</p>
      <DeviceSetupSteps />
      <div class="devices-empty-actions">
        <Button variant="ghost" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
          {t('web.devices.empty_view_guide')}
        </Button>
        <Button variant="primary" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
          {t('web.devices.empty_download')}
        </Button>
      </div>
    </section>
  );
}

function AddDeviceButton() {
  const dialogRef = useRef<HTMLDialogElement>(null);

  function open() {
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  return (
    <>
      <Button variant="primary" type="button" onClick={open}>
        {t('web.devices.add_button')}
      </Button>
      <Dialog dialogRef={dialogRef} class="device-setup-dialog">
        <DialogHeader>{t('web.devices.add_title')}</DialogHeader>
        <p class="invite-desc">{t('web.devices.add_desc')}</p>
        <DeviceSetupSteps />
        <DialogActions
          left={
            <Button variant="ghost" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
              {t('web.devices.add_view_guide')}
            </Button>
          }
        >
          <Button variant="ghost" type="button" onClick={close}>
            {t('web.devices.add_close')}
          </Button>
          <Button variant="primary" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
            {t('web.devices.add_download')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

function DeviceCard({
  device,
  accountDomain,
  onUpdateDevice,
  onRemoveDevice,
}: {
  device: Device;
  // The account's DNS check domain (WEB-073), or null when none is set.
  accountDomain: string | null;
  onUpdateDevice: (id: string, patch: DevicePatch) => Promise<void>;
  onRemoveDevice: (id: string) => Promise<void>;
}) {
  const { route } = useLocation();
  const [name, setName] = useState(device.name);
  const [dnsCheck, setDnsCheck] = useState(!device.dns_filter_disabled);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const dnsOffDialogRef = useRef<HTMLDialogElement>(null);
  const dnsOffConfirmed = useRef(false);

  function openEdit() {
    setName(device.name);
    setDnsCheck(!device.dns_filter_disabled);
    dialogRef.current?.showModal();
  }

  function closeEdit() {
    dialogRef.current?.close();
  }

  function openDeleteDialog() {
    dialogRef.current?.close();
    deleteDialogRef.current?.showModal();
  }

  function closeDeleteDialog() {
    deleteDialogRef.current?.close();
  }

  // WEB-074: turning the check off is confirmed on save, in a second dialog over this one.
  function handleSave(e: Event) {
    e.preventDefault();
    if (!dnsCheck && !device.dns_filter_disabled) {
      dnsOffConfirmed.current = false;
      dnsOffDialogRef.current?.showModal();
      return;
    }
    return save();
  }

  function confirmDnsOff() {
    dnsOffConfirmed.current = true;
    dnsOffDialogRef.current?.close();
    return save();
  }

  // Closing the confirmation any other way (button, Escape, backdrop) keeps the check on.
  function handleDnsOffClosed() {
    if (!dnsOffConfirmed.current) setDnsCheck(true);
  }

  async function save() {
    await once(async () => {
      setSaving(true);
      try {
        const patch: DevicePatch = { name };
        // WEB-074: only send the switch when it changed.
        if (dnsCheck === !!device.dns_filter_disabled) patch.dns_filter_disabled = !dnsCheck;
        await onUpdateDevice(device.id, patch);
        dialogRef.current?.close();
      } catch (err) {
        const message = describeError(err, t('web.devices.save_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setSaving(false);
      }
    });
  }

  async function handleDeleteConfirmed() {
    await once(async () => {
      setDeleting(true);
      try {
        await onRemoveDevice(device.id);
        closeDeleteDialog();
      } catch (err) {
        const message = describeError(err, t('web.devices.delete_failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setDeleting(false);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <span class="vi-card__name">{device.name}</span>
        <DeviceStatusBadge status={device.status} />
      </CardHeader>
      <dl class="vi-card__meta">
        <dt>{t('web.devices.card_platform')}</dt>
        <dd>{device.platform}</dd>
        <dt>{t('web.devices.card_last_upload')}</dt>
        <dd>{formatRelativeTimestamp(device.last_batch_at)}</dd>
        <dt>{t('web.devices.card_dns_check')}</dt>
        <dd>
          {device.dns_filter_disabled
            ? t('web.devices.dns_off')
            : accountDomain
              ? t('web.devices.dns_on')
              : t('web.devices.dns_not_set_up')}
        </dd>
      </dl>
      <CardActions>
        <Button variant="ghost" type="button" onClick={() => route(`/logs?device_id=${device.id}`)}>
          {t('web.devices.view_logs')}
        </Button>
        <Button variant="ghost" type="button" onClick={openEdit}>
          {t('web.devices.edit_button')}
        </Button>
      </CardActions>

      <Dialog dialogRef={dialogRef} busy={saving}>
        <DialogHeader>{t('web.devices.edit_title')}</DialogHeader>
        <form onSubmit={handleSave}>
          <Field label={t('web.devices.name_label')} id={`device-name-${device.id}`}>
            <Input
              id={`device-name-${device.id}`}
              type="text"
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              required
            />
          </Field>
          <div class="device-dns-check">
            <Switch
              id={`device-dns-${device.id}`}
              label={t('web.devices.dns_switch_label')}
              checked={dnsCheck}
              onChange={setDnsCheck}
            />
            {accountDomain ? (
              <p class="hint-text">{t('web.devices.dns_hint', { domain: accountDomain })}</p>
            ) : (
              <p class="hint-text">
                {tx('web.devices.dns_set_domain', {
                  settings: (words) => <a href="/settings">{words}</a>,
                })}
              </p>
            )}
          </div>
          <DialogSecondaryActions>
            <Button
              variant="danger"
              type="button"
              onClick={openDeleteDialog}
              disabled={saving || deleting}
            >
              {t('web.devices.delete_permanently')}
            </Button>
          </DialogSecondaryActions>
          <DialogActions>
            <Button variant="ghost" type="button" onClick={closeEdit} disabled={saving || deleting}>
              {t('web.devices.edit_cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={saving || deleting}>
              {saving ? t('web.devices.edit_saving') : t('web.devices.edit_save')}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      <Dialog dialogRef={dnsOffDialogRef} onClose={handleDnsOffClosed}>
        <DialogHeader>{t('web.devices.dns_off_title')}</DialogHeader>
        <p class="invite-desc">{t('web.devices.dns_off_desc')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            autoFocus
            onClick={() => dnsOffDialogRef.current?.close()}
          >
            {t('web.devices.dns_off_keep')}
          </Button>
          <Button variant="danger" type="button" onClick={() => void confirmDnsOff()}>
            {t('web.devices.dns_off_confirm')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog dialogRef={deleteDialogRef} busy={deleting}>
        <DialogHeader>{t('web.devices.delete_title')}</DialogHeader>
        <p class="invite-desc">{t('web.devices.delete_desc', { device_name: device.name })}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={closeDeleteDialog}
            disabled={saving || deleting}
          >
            {t('web.devices.delete_cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => handleDeleteConfirmed().catch(() => {})}
            disabled={saving || deleting}
          >
            {deleting ? t('web.devices.delete_deleting') : t('web.devices.delete_confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
