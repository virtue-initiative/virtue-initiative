import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogActions,
  DialogHeader,
  Field,
  Input,
  Select,
  Textarea,
  useToast,
} from '@virtueinitiative/shared-web';
import {
  ANNOUNCEMENT_MESSAGE_MAX_LENGTH,
  announcementPlatforms,
  type AnnouncementLevel,
  type AnnouncementPlatform,
} from '@virtueinitiative/shared-web/types';
import { Announcement, CreateAnnouncementPayload } from '../../utils/api/api';
import { api, describeDialogError, describeError } from '../../utils/api';
import { usePromise } from '../../hooks/usePromise';
import { formatRelativeTimestamp } from '../../utils/time';
import { isForbidden } from './forbidden';

const LEVEL_LABELS: Record<AnnouncementLevel, string> = {
  info: 'Info',
  warning: 'Warning',
  urgent: 'Urgent',
};

const LEVEL_BADGES = { info: 'gray', warning: 'yellow', urgent: 'red' } as const;

const PLATFORM_LABELS: Record<AnnouncementPlatform, string> = {
  linux: 'Linux',
  macos: 'macOS',
  windows: 'Windows',
  android: 'Android',
  ios: 'iOS',
};

// Mirrors createAnnouncementSchema's below_version; the API rejects anything else.
const VERSION_PATTERN = '\\d+(\\.\\d+)*';

function platformsLabel(platforms: string[] | null) {
  if (platforms === null) return 'All platforms';
  return platforms.map((p) => PLATFORM_LABELS[p as AnnouncementPlatform] ?? p).join(', ');
}

// web/SPEC.md WEB-072; api/SPEC.md API-068 to API-074.
export function AnnouncementsSection() {
  const { push: pushToast } = useToast();
  const [announcements, setAnnouncements] = useState<Announcement[] | null>(null);

  useEffect(() => {
    api
      .getAdminAnnouncements()
      .then(setAnnouncements)
      .catch((err: unknown) => {
        if (isForbidden(err)) return;
        const message = describeError(err, 'Failed to load announcements');
        if (message) pushToast(message, 'error');
      });
  }, [pushToast]);

  return (
    <section class="dashboard-section">
      <div class="dashboard-section-header">
        <h2>Announcements</h2>
      </div>
      <p class="invite-desc">
        Each device shows the newest announcement that matches its platform and version, below the
        buttons on its main screen. Devices pick up a change when they next fetch their settings,
        about once an hour.
      </p>

      <NewAnnouncementForm
        onCreated={(created) => setAnnouncements((current) => [created, ...(current ?? [])])}
      />

      {announcements === null ? (
        <p class="loading">Loading…</p>
      ) : announcements.length === 0 ? (
        <p class="empty">No announcements. Devices show nothing.</p>
      ) : (
        <div class="admin-flag-list">
          {announcements.map((announcement) => (
            <AnnouncementCard
              key={announcement.id}
              announcement={announcement}
              onSaved={(saved) =>
                setAnnouncements((current) =>
                  (current ?? []).map((a) => (a.id === saved.id ? saved : a)),
                )
              }
              onDeleted={(id) =>
                setAnnouncements((current) => (current ?? []).filter((a) => a.id !== id))
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}

type FormValues = {
  message: string;
  url: string;
  level: AnnouncementLevel;
  allPlatforms: boolean;
  platforms: AnnouncementPlatform[];
  belowVersion: string;
};

function initialValues(announcement?: Announcement): FormValues {
  return {
    message: announcement?.message ?? '',
    url: announcement?.url ?? '',
    level: announcement?.level ?? 'info',
    allPlatforms: announcement?.platforms == null,
    platforms: (announcement?.platforms ?? []) as AnnouncementPlatform[],
    belowVersion: announcement?.below_version ?? '',
  };
}

// WEB-072: the new and edit forms share these fields so they stay identical.
function AnnouncementForm({
  idPrefix,
  formClass,
  initial,
  save,
  submitLabel,
  savingLabel,
  successMessage,
  failureMessage,
  onSaved,
  onCancel,
}: {
  idPrefix: string;
  formClass?: string;
  initial?: Announcement;
  save: (payload: CreateAnnouncementPayload) => Promise<Announcement>;
  submitLabel: string;
  savingLabel: string;
  successMessage: string;
  failureMessage: string;
  onSaved: (announcement: Announcement) => void;
  onCancel?: () => void;
}) {
  const { push: pushToast } = useToast();
  const [values, setValues] = useState<FormValues>(() => initialValues(initial));
  const [saving, trackSave] = usePromise();
  const [error, setError] = useState('');
  const platformsValid = values.allPlatforms || values.platforms.length > 0;

  function set<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function togglePlatform(platform: AnnouncementPlatform, checked: boolean) {
    setValues((current) => ({
      ...current,
      platforms: announcementPlatforms.filter((p) =>
        p === platform ? checked : current.platforms.includes(p),
      ),
    }));
  }

  function handleSubmit(e: Event) {
    e.preventDefault();
    if (!values.message.trim() || !platformsValid) return;
    setError('');
    trackSave(
      save({
        message: values.message.trim(),
        url: values.url.trim() || null,
        level: values.level,
        platforms: values.allPlatforms ? null : values.platforms,
        below_version: values.belowVersion.trim() || null,
      })
        .then((saved) => {
          onSaved(saved);
          if (!initial) setValues(initialValues());
          pushToast(successMessage, 'success');
        })
        .catch((err: unknown) => {
          setError(describeDialogError(err, failureMessage));
        }),
    );
  }

  return (
    <form class={formClass} onSubmit={handleSubmit}>
      <Field label="Message" id={`${idPrefix}-message`}>
        <Textarea
          id={`${idPrefix}-message`}
          value={values.message}
          onInput={(e) => set('message', (e.target as HTMLTextAreaElement).value)}
          maxLength={ANNOUNCEMENT_MESSAGE_MAX_LENGTH}
          rows={2}
          required
        />
      </Field>
      <div class="admin-flag-row">
        <Field label="Link (optional)" id={`${idPrefix}-url`} class="admin-flag-description-field">
          <Input
            id={`${idPrefix}-url`}
            type="url"
            pattern="https://.*"
            title="Use a link that starts with https."
            placeholder="https://virtueinitiative.org/download"
            value={values.url}
            onInput={(e) => set('url', (e.target as HTMLInputElement).value)}
          />
        </Field>
        <Field label="Level" id={`${idPrefix}-level`}>
          <Select
            id={`${idPrefix}-level`}
            value={values.level}
            onChange={(e) =>
              set('level', (e.target as HTMLSelectElement).value as AnnouncementLevel)
            }
          >
            <option value="info">Info (small link)</option>
            <option value="warning">Warning (orange)</option>
            <option value="urgent">Urgent (red)</option>
          </Select>
        </Field>
        <Field label="Show only below version" id={`${idPrefix}-version`}>
          <Input
            id={`${idPrefix}-version`}
            pattern={VERSION_PATTERN}
            title="Whole numbers separated by dots, such as 0.2.0."
            placeholder="Any version"
            value={values.belowVersion}
            onInput={(e) => set('belowVersion', (e.target as HTMLInputElement).value)}
            class="admin-announcement-version"
          />
        </Field>
      </div>
      <fieldset class="admin-announcement-platforms">
        <legend>Platforms</legend>
        <Checkbox
          id={`${idPrefix}-all-platforms`}
          label="All platforms"
          checked={values.allPlatforms}
          onChange={(e) => set('allPlatforms', (e.target as HTMLInputElement).checked)}
        />
        {!values.allPlatforms &&
          announcementPlatforms.map((platform) => (
            <Checkbox
              key={platform}
              id={`${idPrefix}-platform-${platform}`}
              label={PLATFORM_LABELS[platform]}
              checked={values.platforms.includes(platform)}
              onChange={(e) => togglePlatform(platform, (e.target as HTMLInputElement).checked)}
            />
          ))}
      </fieldset>
      {error && <Alert variant="error">{error}</Alert>}
      <div>
        <Button
          variant="primary"
          type="submit"
          disabled={saving || !values.message.trim() || !platformsValid}
        >
          {saving ? savingLabel : submitLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" type="button" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function NewAnnouncementForm({ onCreated }: { onCreated: (announcement: Announcement) => void }) {
  return (
    <AnnouncementForm
      idPrefix="admin-announcement"
      formClass="admin-announcement-new"
      save={(payload) => api.createAdminAnnouncement(payload)}
      submitLabel="Create announcement"
      savingLabel="Creating…"
      successMessage="Announcement created."
      failureMessage="Failed to create announcement"
      onSaved={onCreated}
    />
  );
}

function AnnouncementCard({
  announcement,
  onSaved,
  onDeleted,
}: {
  announcement: Announcement;
  onSaved: (announcement: Announcement) => void;
  onDeleted: (id: string) => void;
}) {
  const { push: pushToast } = useToast();
  const [busy, trackBusy] = usePromise();
  const [editing, setEditing] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const editDialogRef = useRef<HTMLDialogElement>(null);

  function closeEdit() {
    editDialogRef.current?.close();
    setEditing(false);
  }

  function handleSave(saved: Announcement) {
    closeEdit();
    onSaved(saved);
  }

  function handleDelete() {
    setDeleteError('');
    trackBusy(
      api
        .deleteAdminAnnouncement(announcement.id)
        .then(() => {
          deleteDialogRef.current?.close();
          onDeleted(announcement.id);
          pushToast('Announcement deleted.', 'success');
        })
        .catch((err: unknown) => {
          setDeleteError(describeDialogError(err, 'Failed to delete announcement'));
        }),
    );
  }

  return (
    <Card class="admin-flag">
      <div class="admin-flag-header">
        <Badge variant={LEVEL_BADGES[announcement.level]}>{LEVEL_LABELS[announcement.level]}</Badge>
        <span>{platformsLabel(announcement.platforms)}</span>
        <span>
          {announcement.below_version
            ? `Versions below ${announcement.below_version}`
            : 'All versions'}
        </span>
        <span class="admin-flag-updated">
          Created {formatRelativeTimestamp(announcement.created_at)}.
        </span>
      </div>
      <p class="admin-announcement-message">{announcement.message}</p>
      {announcement.url && (
        <a class="admin-announcement-url" href={announcement.url} target="_blank" rel="noreferrer">
          {announcement.url}
        </a>
      )}

      <div class="admin-flag-footer">
        <Button
          variant="ghost"
          type="button"
          disabled={busy}
          onClick={() => {
            setEditing(true);
            editDialogRef.current?.showModal();
          }}
        >
          Edit
        </Button>
        <Button
          variant="danger"
          type="button"
          disabled={busy}
          onClick={() => {
            setDeleteError('');
            deleteDialogRef.current?.showModal();
          }}
        >
          Delete
        </Button>
      </div>

      {/* onClose also covers the × button and a click outside. */}
      <Dialog dialogRef={editDialogRef} onClose={() => setEditing(false)}>
        <DialogHeader>Edit announcement</DialogHeader>
        {editing && (
          <AnnouncementForm
            idPrefix={`admin-announcement-edit-${announcement.id}`}
            initial={announcement}
            save={(payload) => api.updateAdminAnnouncement(announcement.id, payload)}
            submitLabel="Save changes"
            savingLabel="Saving…"
            successMessage="Announcement updated."
            failureMessage="Failed to update announcement"
            onSaved={handleSave}
            onCancel={closeEdit}
          />
        )}
      </Dialog>

      <Dialog dialogRef={deleteDialogRef}>
        <DialogHeader>Delete announcement</DialogHeader>
        <p class="invite-desc">
          Delete this announcement? Devices stop showing it when they next fetch their settings.
        </p>
        {deleteError && <Alert variant="error">{deleteError}</Alert>}
        <DialogActions>
          <Button
            variant="ghost"
            type="button"
            disabled={busy}
            onClick={() => deleteDialogRef.current?.close()}
          >
            Cancel
          </Button>
          <Button variant="danger" type="button" disabled={busy} onClick={handleDelete}>
            {busy ? 'Deleting…' : 'Delete announcement'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
