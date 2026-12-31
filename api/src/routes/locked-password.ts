import { Hono } from 'hono';
import { authenticateWebSession } from '../middleware/auth';
import { validateZ } from '../middleware/validation';
import {
  createLockedPassword,
  findOwnedLockedPassword,
  findUserById,
  listAcceptedNotificationTargetsForUser,
  listLockedPasswordsForOwner,
  markLockedPasswordAccessed,
  markLockedPasswordDeleted,
  restoreLockedPassword,
  deleteLockedPasswordById,
} from '../lib/db';
import { sendEmail } from '../lib/email';
import { renderLockedPasswordAccessedTemplate } from '../lib/email/templates';
import { Env, Variables } from '../types/bindings';
import { apiError, notFound } from '../lib/errors';
import {
  createLockedPasswordSchema,
  type RevealLockedPasswordResponse,
} from '../../../shared-web/types';

const lockedPasswords = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * API-046: emails every watcher. Returns false if any email was not accepted for sending.
 * An unverified or bounced watcher is skipped by sendEmail, which does not count.
 */
async function notifyWatchersAboutLockedPasswordAccess(
  db: D1Database,
  env: Env,
  ownerId: string,
  label: string,
) {
  const owner = await findUserById(db, ownerId);
  if (!owner) {
    return true;
  }

  let allAccepted = true;
  const targets = await listAcceptedNotificationTargetsForUser(db, ownerId);
  for (const target of targets) {
    const email = renderLockedPasswordAccessedTemplate({
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      ownerName: owner.name,
      ownerEmail: owner.email,
      label,
    });

    try {
      await sendEmail({
        env,
        db,
        kind: 'locked_password_accessed',
        recipient: target.watcher_email,
        recipientEmailVerified: target.watcher_email_verified,
        subject: email.subject,
        text: email.text,
        html: email.html,
        related_user_id: ownerId,
        related_partnership_id: target.partnership_id,
        metadata: { label },
      });
    } catch (error) {
      allAccepted = false;
      console.error('failed to send locked password alert', error);
    }
  }

  return allAccepted;
}

lockedPasswords.post(
  '/',
  authenticateWebSession(),
  validateZ('json', createLockedPasswordSchema),
  async (c) => {
    const { label, wrapped_value, suite = 'x25519' } = c.req.valid('json');
    const id = crypto.randomUUID();

    await createLockedPassword(c.env.DB, {
      id,
      owner_id: c.get('sub'),
      label,
      wrapped_value,
      suite,
      created_at: Date.now(),
    });

    return c.json({ id });
  },
);

lockedPasswords.get('/', authenticateWebSession(), async (c) => {
  const rows = await listLockedPasswordsForOwner(c.env.DB, c.get('sub'));

  return c.json(
    rows.map((row) => ({
      id: row.id,
      label: row.label,
      created_at: row.created_at,
      accessed_at: row.accessed_at,
      deleted_at: row.deleted_at,
    })),
  );
});

lockedPasswords.post('/:id/reveal', authenticateWebSession(), async (c) => {
  const id = c.req.param('id');
  const ownerId = c.get('sub');
  const entry = await findOwnedLockedPassword(c.env.DB, id, ownerId);

  if (!entry) {
    return notFound(c);
  }

  const accessedAt = entry.accessed_at ?? Date.now();

  if (entry.accessed_at === null) {
    // API-046: alert first, mark second. A failure here, or the Worker dying, leaves the
    // entry unaccessed, so the next try alerts again. Two requests at once may both alert.
    const alerted = await notifyWatchersAboutLockedPasswordAccess(
      c.env.DB,
      c.env,
      ownerId,
      entry.label,
    );
    if (!alerted) {
      return apiError(c, {
        code: 'alert_not_sent',
        error: "We couldn't email your partners, so the password stays locked. Try again.",
        status: 503,
      });
    }
    await markLockedPasswordAccessed(c.env.DB, id, accessedAt);
  }

  return c.json<RevealLockedPasswordResponse>({
    wrapped_value: entry.wrapped_value,
    suite: entry.suite,
    accessed_at: accessedAt,
  });
});

lockedPasswords.delete('/:id', authenticateWebSession(), async (c) => {
  const id = c.req.param('id');
  const entry = await findOwnedLockedPassword(c.env.DB, id, c.get('sub'));

  if (!entry) {
    return notFound(c);
  }

  await markLockedPasswordDeleted(c.env.DB, id, Date.now());

  return c.body(null, 204);
});

lockedPasswords.post('/:id/restore', authenticateWebSession(), async (c) => {
  const id = c.req.param('id');
  const entry = await findOwnedLockedPassword(c.env.DB, id, c.get('sub'));

  if (!entry) {
    return notFound(c);
  }

  await restoreLockedPassword(c.env.DB, id);

  return c.body(null, 204);
});

lockedPasswords.delete('/:id/permanent', authenticateWebSession(), async (c) => {
  const id = c.req.param('id');
  const entry = await findOwnedLockedPassword(c.env.DB, id, c.get('sub'));

  if (!entry) {
    return notFound(c);
  }

  await deleteLockedPasswordById(c.env.DB, id);

  return c.body(null, 204);
});

export default lockedPasswords;
