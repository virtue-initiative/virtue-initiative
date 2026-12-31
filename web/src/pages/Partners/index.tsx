import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSingleFlight } from '../../hooks/usePromise';
import { useLocation } from 'preact-iso';
import {
  Device,
  WatchingPartner,
  WatcherPartner,
  describeError,
  useAPIContext,
  useDevices,
  usePartners,
} from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { DeviceStatusBadge } from '../../components/DeviceStatusBadge';
import { PartnersIcon } from '../../components/icons';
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
  Input,
  useToast,
} from '@virtueinitiative/shared-web';
import {
  formatCompactRelativeTimestamp,
  formatDate,
  formatRelativeTimestamp,
} from '../../utils/time';
import { t, tx } from '../../generated/text';
import './style.css';

const MAX_LISTED_DEVICES = 4;

function UserPlusIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.5}
      width="1.1em"
      height="1.1em"
      style={{ flexShrink: 0 }}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M18 7.5v3m0 0v3m0-3h3m-3 0h-3m-2.25-4.125a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0ZM3 19.235v-.11a6.375 6.375 0 0 1 12.75 0v.109A12.318 12.318 0 0 1 9.374 21c-2.331 0-4.512-.645-6.374-1.766Z"
      />
    </svg>
  );
}

export function Partners() {
  const api = useAPIContext();
  const { devices } = useDevices();
  const { watchings: watching, watchers } = usePartners();

  // Partner and device caches otherwise live for the whole session, so invite
  // status and partners' device status would go stale. Refetch on open; the
  // cached cards stay up meanwhile.
  useEffect(() => {
    void api?.refreshPartners();
    void api?.refreshDevices();
  }, [api]);

  const invitePartner = (email: string, replaceId?: string) =>
    api ? api.invitePartner(email, replaceId) : Promise.reject(new Error('Not signed in'));
  const removeWatching = (id: string) =>
    api ? api.stopWatching(id) : Promise.reject(new Error('Not signed in'));
  const removeWatcher = (id: string) =>
    api ? api.removeWatcher(id) : Promise.reject(new Error('Not signed in'));

  const devicesByOwner = useMemo(() => {
    const map = new Map<string, Device[]>();
    for (const device of devices) {
      const ownerDevices = map.get(device.owner) ?? [];
      ownerDevices.push(device);
      map.set(device.owner, ownerDevices);
    }
    return map;
  }, [devices]);
  const acceptedWatching = useMemo(
    () => watching.filter((partner) => partner.status === 'accepted'),
    [watching],
  );
  const pendingWatching = useMemo(
    () => watching.filter((partner) => partner.status !== 'accepted'),
    [watching],
  );
  const acceptedWatchers = useMemo(
    () => watchers.filter((partner) => partner.status === 'accepted'),
    [watchers],
  );
  const pendingWatchers = useMemo(
    () => watchers.filter((partner) => partner.status !== 'accepted'),
    [watchers],
  );

  return (
    <div class="dashboard">
      <PageHeading icon={<PartnersIcon />}>{t('web.partners.heading')}</PageHeading>
      <section class="dashboard-section">
        <div class="dashboard-section-header">
          <h2>{t('web.partners.you_monitor_heading')}</h2>
        </div>
        <PartnerArea
          kind="watching"
          emptyLabel={t('web.partners.empty_watching')}
          pending={pendingWatching}
          accepted={acceptedWatching}
          partnerDevicesByOwner={devicesByOwner}
          onRemoveWatching={removeWatching}
          onRemoveWatcher={removeWatcher}
        />
      </section>

      <section class="dashboard-section">
        <div class="dashboard-section-header">
          <h2>{t('web.partners.monitor_you_heading')}</h2>
          <InviteButton onInvitePartner={invitePartner} />
        </div>
        <PartnerArea
          kind="watcher"
          emptyLabel={t('web.partners.empty_watchers')}
          pending={pendingWatchers}
          accepted={acceptedWatchers}
          partnerDevicesByOwner={devicesByOwner}
          onRemoveWatching={removeWatching}
          onRemoveWatcher={removeWatcher}
          onInvitePartner={invitePartner}
        />
      </section>
    </div>
  );
}

function PartnerArea({
  kind,
  emptyLabel,
  pending,
  accepted,
  partnerDevicesByOwner,
  onRemoveWatching,
  onRemoveWatcher,
  onInvitePartner,
}: {
  kind: 'watching' | 'watcher';
  emptyLabel: string;
  pending: Array<WatchingPartner | WatcherPartner>;
  accepted: Array<WatchingPartner | WatcherPartner>;
  partnerDevicesByOwner: Map<string, Device[]>;
  onRemoveWatching: (id: string) => Promise<void>;
  onRemoveWatcher: (id: string) => Promise<void>;
  onInvitePartner?: InvitePartner;
}) {
  const partners = [...pending, ...accepted];
  // Only the "watching" cards carry a device table, which needs room for three columns.
  const isWatchingPanel = kind === 'watching';

  return (
    <section class="partners-panel">
      {partners.length === 0 ? (
        <p class="empty">{emptyLabel}</p>
      ) : (
        <CardGrid class={isWatchingPanel ? 'partners-grid--wide' : undefined}>
          {partners.map((partner) =>
            partner.status !== 'accepted' ? (
              <PendingPartnerCard
                key={partner.id}
                kind={kind}
                partner={partner}
                onRemoveWatching={onRemoveWatching}
                onRemoveWatcher={onRemoveWatcher}
                onInvitePartner={onInvitePartner}
              />
            ) : (
              <PartnerCard
                key={partner.id}
                kind={kind}
                partner={partner}
                devices={
                  kind === 'watching' ? (partnerDevicesByOwner.get(partner.user.id) ?? []) : []
                }
                onRemoveWatching={onRemoveWatching}
                onRemoveWatcher={onRemoveWatcher}
              />
            ),
          )}
        </CardGrid>
      )}
    </section>
  );
}

type InvitePartner = (email: string, replaceId?: string) => Promise<'pending' | 'invite_failed'>;

function bouncedMessage(email: string) {
  return t('web.partners.invite_bounced', { email });
}

function InviteButton({ onInvitePartner }: { onInvitePartner: InvitePartner }) {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);

  function open() {
    setEmail('');
    setError('');
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    await once(async () => {
      setLoading(true);
      setError('');
      try {
        const status = await onInvitePartner(email);
        close();
        if (status === 'invite_failed') pushToast(bouncedMessage(email), 'error');
      } catch (err) {
        const message = describeError(err, t('web.partners.invite_error_fallback'));
        if (message) setError(message);
      } finally {
        setLoading(false);
      }
    });
  }

  return (
    <>
      <Button variant="primary" type="button" onClick={open} style={{ gap: '0.4rem' }}>
        <UserPlusIcon /> {t('web.partners.invite_button')}
      </Button>
      <Dialog dialogRef={dialogRef} busy={loading}>
        <DialogHeader>{t('web.partners.invite_title')}</DialogHeader>
        <p class="invite-desc">
          {tx('web.partners.invite_body', {
            view: (words) => <b>{words}</b>,
            after: (words) => <b>{words}</b>,
          })}
        </p>
        <form onSubmit={handleSubmit}>
          <Field label={t('web.partners.invite_email_label')} error={error}>
            <Input
              type="email"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              placeholder={t('web.partners.invite_email_placeholder')}
              required
              autoFocus
            />
          </Field>
          <DialogActions>
            <Button variant="ghost" type="button" onClick={close}>
              {t('web.partners.invite_cancel')}
            </Button>
            <Button variant="primary" type="submit" disabled={loading}>
              {loading ? t('web.partners.invite_sending') : t('web.partners.invite_submit')}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}

function PendingPartnerCard({
  kind,
  partner,
  onRemoveWatching,
  onRemoveWatcher,
  onInvitePartner,
}: {
  kind: 'watching' | 'watcher';
  partner: WatchingPartner | WatcherPartner;
  onRemoveWatching: (id: string) => Promise<void>;
  onRemoveWatcher: (id: string) => Promise<void>;
  onInvitePartner?: InvitePartner;
}) {
  const [action, setAction] = useState<'remove' | 'resend' | null>(null);
  const [resendEmail, setResendEmail] = useState(partner.user.email);
  const [resendError, setResendError] = useState('');
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const confirmRef = useRef<HTMLDialogElement>(null);
  const resendRef = useRef<HTMLDialogElement>(null);
  const partnerLabel = partner.user.name ?? partner.user.email;
  const partnerEmailTooltip = partner.user.name ? undefined : partner.user.email;
  const partnerName = partnerLabel;
  const inviteFailed = partner.status === 'invite_failed';

  function openResend() {
    setResendEmail(partner.user.email);
    setResendError('');
    resendRef.current?.showModal();
  }

  async function resend(e: Event) {
    e.preventDefault();
    if (!onInvitePartner) return;
    await once(async () => {
      setAction('resend');
      setResendError('');
      try {
        // Resending replaces this invite, so this card goes away with it.
        const status = await onInvitePartner(resendEmail, partner.id);
        resendRef.current?.close();
        if (status === 'invite_failed') pushToast(bouncedMessage(resendEmail), 'error');
      } catch (err) {
        const message = describeError(err, t('web.partners.resend_error_fallback'));
        if (message) setResendError(message);
      } finally {
        setAction(null);
      }
    });
  }

  async function removeConfirmed() {
    await once(async () => {
      setAction('remove');
      try {
        await (kind === 'watching' ? onRemoveWatching(partner.id) : onRemoveWatcher(partner.id));
      } catch (err) {
        const message = describeError(err, t('web.partners.pending_remove_error_fallback'));
        if (message) pushToast(message, 'error');
        setAction(null);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <span class="vi-card__name" title={partnerEmailTooltip}>
          {partnerLabel}
        </span>
        {inviteFailed ? (
          <Badge variant="red">{t('web.partners.badge_invite_failed')}</Badge>
        ) : (
          <Badge variant="yellow">{t('web.partners.badge_pending')}</Badge>
        )}
      </CardHeader>
      <CardActions>
        {inviteFailed && onInvitePartner && (
          <Button variant="ghost" type="button" onClick={openResend} disabled={action !== null}>
            {t('web.partners.resend_button')}
          </Button>
        )}
        <Button
          variant="danger"
          type="button"
          onClick={() => confirmRef.current?.showModal()}
          disabled={action !== null}
        >
          {action === 'remove'
            ? t('web.partners.pending_remove_removing')
            : t('web.partners.pending_remove_button')}
        </Button>
      </CardActions>
      {inviteFailed && (
        <Dialog dialogRef={resendRef} busy={action === 'resend'}>
          <DialogHeader>{t('web.partners.resend_heading')}</DialogHeader>
          <p class="invite-desc">
            {tx(
              'web.partners.resend_body',
              { email: (words) => <b>{words}</b> },
              { email: partner.user.email },
            )}
          </p>
          <form onSubmit={resend}>
            <Field label={t('web.partners.resend_email_label')} error={resendError}>
              <Input
                type="email"
                value={resendEmail}
                onInput={(e) => setResendEmail((e.target as HTMLInputElement).value)}
                placeholder={t('web.partners.resend_email_placeholder')}
                required
                autoFocus
              />
            </Field>
            <DialogActions>
              <Button
                variant="ghost"
                type="button"
                onClick={() => resendRef.current?.close()}
                disabled={action !== null}
              >
                {t('web.partners.resend_cancel')}
              </Button>
              <Button variant="primary" type="submit" disabled={action !== null}>
                {action === 'resend'
                  ? t('web.partners.resend_sending')
                  : t('web.partners.resend_submit')}
              </Button>
            </DialogActions>
          </form>
        </Dialog>
      )}
      <Dialog dialogRef={confirmRef} busy={action !== null}>
        <DialogHeader>
          {t('web.partners.pending_remove_heading', { name: partnerName })}
        </DialogHeader>
        <p class="invite-desc">{t('web.partners.pending_remove_body')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => confirmRef.current?.close()}
            disabled={action !== null}
          >
            {t('web.partners.pending_remove_cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => {
              confirmRef.current?.close();
              removeConfirmed().catch(() => {});
            }}
            disabled={action !== null}
          >
            {action === 'remove'
              ? t('web.partners.pending_remove_confirm_removing')
              : t('web.partners.pending_remove_confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

function PartnerDeviceRow({ device, onOpen }: { device: Device; onOpen: () => void }) {
  return (
    <div class="partner-device-row">
      {/* The name button stretches over the whole row (see the ::after rule in
          style.css), so the row still opens the device's logs from anywhere the
          status link doesn't cover. */}
      <button
        class="partner-device-name partner-device-open"
        type="button"
        onClick={onOpen}
        title={device.name}
      >
        {device.name}
      </button>
      <span
        class="partner-device-activity"
        title={t('web.partners.device_last_seen_title', {
          time: formatRelativeTimestamp(device.last_batch_at),
        })}
      >
        ({formatCompactRelativeTimestamp(device.last_batch_at)})
      </span>
      <DeviceStatusBadge status={device.status} class="partner-device-status" />
    </div>
  );
}

function PartnerCard({
  kind,
  partner,
  devices,
  onRemoveWatching,
  onRemoveWatcher,
}: {
  kind: 'watching' | 'watcher';
  partner: WatchingPartner | WatcherPartner;
  devices: Device[];
  onRemoveWatching: (id: string) => Promise<void>;
  onRemoveWatcher: (id: string) => Promise<void>;
}) {
  const { route } = useLocation();
  const isWatching = kind === 'watching';
  const [action, setAction] = useState<'remove' | null>(null);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const confirmRef = useRef<HTMLDialogElement>(null);
  const allDevicesRef = useRef<HTMLDialogElement>(null);
  const partnerLabel = partner.user.name ?? partner.user.email;
  const partnerEmailTooltip = partner.user.name ? undefined : partner.user.email;
  const partnerName = partnerLabel;

  function openDeviceLogs(deviceId: string) {
    allDevicesRef.current?.close();
    route(`/logs/${partner.user.id}?device_id=${deviceId}`);
  }

  async function removeConfirmed() {
    await once(async () => {
      setAction('remove');
      try {
        await (isWatching ? onRemoveWatching(partner.id) : onRemoveWatcher(partner.id));
      } catch (err) {
        const message = describeError(err, t('web.partners.partner_remove_error_fallback'));
        if (message) pushToast(message, 'error');
        setAction(null);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <span class="vi-card__name" title={partnerEmailTooltip}>
          {partnerLabel}
        </span>
        {!isWatching && (
          <Button
            variant="danger"
            type="button"
            onClick={() => confirmRef.current?.showModal()}
            disabled={action !== null}
          >
            {action === 'remove'
              ? t('web.partners.partner_remove_removing')
              : t('web.partners.partner_remove_button')}
          </Button>
        )}
      </CardHeader>
      {!isWatching && (
        <dl class="partner-details">
          <dt>{t('web.partners.partner_email_label')}</dt>
          <dd title={partner.user.email}>{partner.user.email}</dd>
          {partner.accepted_at !== undefined && (
            <>
              <dt>{t('web.partners.partner_added_label')}</dt>
              <dd>{formatDate(partner.accepted_at)}</dd>
            </>
          )}
        </dl>
      )}
      {isWatching && (
        <div class="partner-devices">
          <h3 class="eyebrow partner-devices-heading">
            {t('web.partners.partner_devices_heading')}
          </h3>
          {devices.length === 0 && (
            <p class="empty partner-devices-empty">{t('web.partners.partner_no_devices')}</p>
          )}
          <div class="partner-device-list">
            {devices.slice(0, MAX_LISTED_DEVICES).map((device) => (
              <PartnerDeviceRow
                key={device.id}
                device={device}
                onOpen={() => openDeviceLogs(device.id)}
              />
            ))}
          </div>
          {devices.length > MAX_LISTED_DEVICES && (
            <button
              class="partner-device-more"
              type="button"
              onClick={() => allDevicesRef.current?.showModal()}
            >
              {t('web.partners.more_devices', { extra: devices.length - MAX_LISTED_DEVICES })}
            </button>
          )}
        </div>
      )}
      {isWatching && (
        <CardActions>
          {partner.user.id && (
            <Button variant="ghost" type="button" onClick={() => route(`/logs/${partner.user.id}`)}>
              {t('web.partners.partner_view_logs')}
            </Button>
          )}
          <Button
            variant="danger"
            type="button"
            onClick={() => confirmRef.current?.showModal()}
            disabled={action !== null}
          >
            {action === 'remove'
              ? t('web.partners.partner_remove_watcher_removing')
              : t('web.partners.partner_remove_watcher_button')}
          </Button>
        </CardActions>
      )}
      <Dialog dialogRef={confirmRef} busy={action !== null}>
        <DialogHeader>
          {t('web.partners.partner_remove_heading', { name: partnerName })}
        </DialogHeader>
        <p class="invite-desc">{t('web.partners.partner_remove_body')}</p>
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            onClick={() => confirmRef.current?.close()}
            disabled={action !== null}
          >
            {t('web.partners.partner_remove_cancel')}
          </Button>
          <Button
            variant="danger"
            type="button"
            onClick={() => {
              confirmRef.current?.close();
              removeConfirmed().catch(() => {});
            }}
            disabled={action !== null}
          >
            {action === 'remove'
              ? t('web.partners.partner_remove_confirm_removing')
              : t('web.partners.partner_remove_confirm')}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog dialogRef={allDevicesRef}>
        <DialogHeader>
          {t('web.partners.devices_dialog_heading', { name: partnerName })}
        </DialogHeader>
        <h3 class="eyebrow partner-devices-heading">
          {t('web.partners.devices_dialog_section_heading')}
        </h3>
        <div class="partner-device-list partner-device-list--dialog">
          {devices.map((device) => (
            <PartnerDeviceRow
              key={device.id}
              device={device}
              onOpen={() => openDeviceLogs(device.id)}
            />
          ))}
        </div>
        <DialogActions>
          <Button variant="ghost" type="button" onClick={() => allDevicesRef.current?.close()}>
            {t('web.partners.devices_dialog_close')}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
