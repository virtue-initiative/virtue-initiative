import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSingleFlight } from '../../hooks/usePromise';
import { useLocation } from 'preact-iso';
import { Device, describeDialogError, useAPIContext, useDevices, useUser } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { DeviceStatusBadge } from '../../components/DeviceStatusBadge';
import { DevicesIcon } from '../../components/icons';
import {
  Alert,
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
} from '@virtueinitiative/shared-web';
import { formatRelativeTimestamp } from '../../utils/time';
import { LANDING_URL } from '../../utils/landing-url';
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
        Devices
      </PageHeading>
      {!loaded ? (
        <p class="loading">Loading…</p>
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
          <span class="device-setup-step-label">Download the app.</span>
          Choose the installer for the device you want to monitor.
        </li>
        <li>
          <span class="device-setup-step-label">Follow the installation instructions.</span>
          Use the platform-specific setup guide if you need it.
        </li>
        <li>
          <span class="device-setup-step-label">Log in on that device.</span>
          Once the app signs in and uploads, it will show up here. On iPhone and iPad, also turn on
          the Safari extension.
        </li>
      </ol>
      <p class="device-setup-note">
        The iPhone and iPad app is in TestFlight, not the App Store. Get it from the download page.
      </p>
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
        Add your first device
      </h2>
      <p class="devices-empty-desc">
        Nothing is being monitored yet. Install Virtue on a phone or computer and sign in with this
        account to get started.
      </p>
      <DeviceSetupSteps />
      <div class="devices-empty-actions">
        <Button variant="ghost" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
          View guide
        </Button>
        <Button variant="primary" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
          Download the app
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
        Add device
      </Button>
      <Dialog dialogRef={dialogRef} class="device-setup-dialog">
        <DialogHeader>Add device</DialogHeader>
        <p class="invite-desc">
          Set up Virtue on a phone or computer, then sign in with this account so it starts
          appearing in your dashboard.
        </p>
        <DeviceSetupSteps />
        <DialogActions
          left={
            <Button variant="ghost" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
              View guide
            </Button>
          }
        >
          <Button variant="ghost" type="button" onClick={close}>
            Close
          </Button>
          <Button variant="primary" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
            Download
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
  const [saveError, setSaveError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const once = useSingleFlight();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const dnsOffDialogRef = useRef<HTMLDialogElement>(null);
  const dnsOffConfirmed = useRef(false);

  function openEdit() {
    setName(device.name);
    setDnsCheck(!device.dns_filter_disabled);
    setSaveError('');
    dialogRef.current?.showModal();
  }

  function closeEdit() {
    dialogRef.current?.close();
  }

  function openDeleteDialog() {
    dialogRef.current?.close();
    setDeleteError('');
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
      setSaveError('');
      try {
        const patch: DevicePatch = { name };
        // WEB-074: only send the switch when it changed.
        if (dnsCheck === !!device.dns_filter_disabled) patch.dns_filter_disabled = !dnsCheck;
        await onUpdateDevice(device.id, patch);
        dialogRef.current?.close();
      } catch (err) {
        setSaveError(describeDialogError(err, 'Failed to save'));
      } finally {
        setSaving(false);
      }
    });
  }

  async function handleDeleteConfirmed() {
    await once(async () => {
      setDeleting(true);
      setDeleteError('');
      try {
        await onRemoveDevice(device.id);
        closeDeleteDialog();
      } catch (err) {
        setDeleteError(describeDialogError(err, 'Failed to delete device'));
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
        <dt>Platform</dt>
        <dd>{device.platform}</dd>
        <dt>Last upload</dt>
        <dd>{formatRelativeTimestamp(device.last_batch_at)}</dd>
        <dt>DNS check</dt>
        <dd>{device.dns_filter_disabled ? 'Off' : accountDomain ? 'On' : 'Not set up'}</dd>
      </dl>
      <CardActions>
        <Button variant="ghost" type="button" onClick={() => route(`/logs?device_id=${device.id}`)}>
          View logs
        </Button>
        <Button variant="ghost" type="button" onClick={openEdit}>
          Edit
        </Button>
      </CardActions>

      <Dialog dialogRef={dialogRef} busy={saving}>
        <DialogHeader>Edit device</DialogHeader>
        <form onSubmit={handleSave}>
          <Field label="Name" id={`device-name-${device.id}`}>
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
              label="Check the DNS filter on this device"
              checked={dnsCheck}
              onChange={setDnsCheck}
            />
            {accountDomain ? (
              <p class="hint-text">
                This device checks that your DNS check domain, {accountDomain}, stays blocked. Turn
                it off for a device that uses its own DNS, such as a work laptop. Your partners are
                notified when you turn it off.
              </p>
            ) : (
              <p class="hint-text">
                Set a DNS check domain in <a href="/settings">Settings</a> to use this check.
              </p>
            )}
          </div>
          {saveError && <Alert variant="error">{saveError}</Alert>}
          <DialogSecondaryActions>
            <Button
              variant="danger"
              type="button"
              onClick={openDeleteDialog}
              disabled={saving || deleting}
            >
              Delete device permanently
            </Button>
          </DialogSecondaryActions>
          <DialogActions>
            <Button variant="ghost" type="button" onClick={closeEdit} disabled={saving || deleting}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving || deleting}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      <Dialog dialogRef={dnsOffDialogRef} onClose={handleDnsOffClosed}>
        <DialogHeader>Turn off the DNS check on this device?</DialogHeader>
        <p class="invite-desc">
          This check is here to protect you. If you turn it off for this device, your partners are
          notified.
        </p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            autoFocus
            onClick={() => dnsOffDialogRef.current?.close()}
          >
            Keep it on
          </Button>
          <Button variant="danger" type="button" onClick={() => void confirmDnsOff()}>
            Turn off
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog dialogRef={deleteDialogRef} busy={deleting}>
        <DialogHeader>Delete device</DialogHeader>
        <p class="invite-desc">
          Delete "{device.name}"? This permanently removes its logs and uploads, and your partners
          will be notified.
        </p>
        {deleteError && <Alert variant="error">{deleteError}</Alert>}
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={closeDeleteDialog}
            disabled={saving || deleting}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => handleDeleteConfirmed().catch(() => {})}
            disabled={saving || deleting}
          >
            {deleting ? 'Deleting…' : 'Delete device'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
