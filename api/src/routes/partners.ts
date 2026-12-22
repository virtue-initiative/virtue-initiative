import { Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { authenticateWebSession } from '../middleware/auth';
import { validateZ } from '../middleware/validation';
import {
  acceptPartner,
  consumeEmailToken,
  createPartner,
  createEmailToken,
  deletePartnerById,
  findPartnerByInviteTokenHash,
  findPartnerById,
  findPartnerInviteForOwner,
  findPartnerForOwnerAndUser,
  findUserById,
  listIncomingPartners,
  listOwnedPartners,
} from '../lib/db';
import {
  renderPartnerAcceptedTemplate,
  renderPartnerInviteTemplate,
  renderPartnerRemovedTemplate,
} from '../lib/email/templates';
import { PARTNER_INVITE_TTL_MS } from '../lib/email-domain';
import {
  createPartnerSchema,
  inviteTokenSchema,
  type CreatePartnerResponse,
} from '../../../shared-web/types';
import { sendEmail } from '../lib/email';
import { confirmEmail } from '../lib/email-verification';
import { serializeWatchers, serializeWatching } from '../lib/serializers';
import { generateOpaqueToken, hasTokenPurpose, hashOpaqueToken } from '../lib/tokens';
import { Env, Variables } from '../types/bindings';
import { apiError, emailLimitReached, notFound } from '../lib/errors';

const partners = new Hono<{ Bindings: Env; Variables: Variables }>();

/** Ends one invite's token, and not its owner's other invites. It stays counted (API-077). */
function endPartnerInvite(db: D1Database, tokenId: string) {
  return consumeEmailToken(
    db,
    { id: tokenId, user_id: null, purpose: 'partner_invite' },
    Date.now(),
  );
}

partners.post(
  '/partner',
  authenticateWebSession(),
  validateZ('json', createPartnerSchema),
  async (c) => {
    const userId = c.get('sub');
    const currentUser = await findUserById(c.env.DB, userId);
    const { email, replace_id: replaceId } = c.req.valid('json');

    if (!currentUser) {
      return notFound(c);
    }

    if (currentUser.email.toLowerCase() === email) {
      return apiError(c, {
        code: 'cannot_invite_self',
        // Released web clients match this exact string to read details (API-075).
        error: 'Bad Request',
        status: 400,
        details: { email: ['Cannot invite yourself'] },
      });
    }

    // API-023: resending replaces an invite that was never accepted.
    const replaced = replaceId ? await findPartnerById(c.env.DB, replaceId) : null;
    if (
      replaceId &&
      (!replaced || replaced.watching_user_id !== userId || replaced.status !== 'pending')
    ) {
      return notFound(c);
    }

    const existing = await findPartnerInviteForOwner(c.env.DB, userId, email);

    if (existing && existing.id !== replaced?.id) {
      return apiError(c, {
        code: 'partnership_exists',
        error: 'A partnership already exists with that address. Remove it before inviting again.',
        status: 409,
      });
    }

    const id = uuidv4();
    const inviteTokenId = uuidv4();
    const now = Date.now();
    const inviteToken = generateOpaqueToken('partner_invite');
    const inviteTokenHash = hashOpaqueToken(inviteToken);

    const created = await createEmailToken(
      c.env.DB,
      {
        id: inviteTokenId,
        // Whoever invites, so that their invites can be counted (API-077).
        user_id: userId,
        email,
        purpose: 'partner_invite',
        token_hash: inviteTokenHash,
        expires_at: now + PARTNER_INVITE_TTL_MS,
        created_at: now,
      },
      currentUser.email_verified !== 1,
    );
    if (!created) {
      return emailLimitReached(c);
    }

    if (replaced) {
      await deletePartnerById(c.env.DB, replaced.id);
      if (replaced.invite_token_id) {
        await endPartnerInvite(c.env.DB, replaced.invite_token_id);
      }
    }

    await createPartner(c.env.DB, {
      id,
      watching_user_id: userId,
      watcher_email: email,
      invite_token_id: inviteTokenId,
      created_at: now,
    });

    const inviteEmail = renderPartnerInviteTemplate({
      ownerName: currentUser.name,
      ownerEmail: currentUser.email,
      ownerEmailConfirmed: currentUser.email_verified === 1,
      appName: c.env.APP_NAME,
      appUrl: c.env.APP_URL,
      inviteUrl: `${c.env.APP_URL}/invite-accept?partner_token=${encodeURIComponent(inviteToken)}`,
    });
    const sent = await sendEmail({
      env: c.env,
      db: c.env.DB,
      kind: 'partner_invite',
      recipient: email,
      subject: inviteEmail.subject,
      text: inviteEmail.text,
      html: inviteEmail.html,
      related_user_id: userId,
      related_partnership_id: id,
      email_token_id: inviteTokenId,
      metadata: { partnerEmail: email, inviteToken },
    });

    return c.json<CreatePartnerResponse>(
      { id, status: sent.bounce_id ? 'invite_failed' : 'pending' },
      200,
    );
  },
);

partners.post('/partner/validate', validateZ('json', inviteTokenSchema), async (c) => {
  const { token } = c.req.valid('json');

  if (!hasTokenPurpose(token, 'partner_invite')) {
    return apiError(c, {
      code: 'invalid_invite',
      error: 'Invalid or expired invite. Ask for a new invitation.',
      status: 400,
    });
  }

  const invite = await findPartnerByInviteTokenHash(c.env.DB, hashOpaqueToken(token));

  if (
    !invite ||
    invite.status !== 'pending' ||
    invite.invite_consumed_at ||
    !invite.invite_expires_at ||
    invite.invite_expires_at < Date.now()
  ) {
    return apiError(c, {
      code: 'invalid_invite',
      error: 'Invalid or expired invite. Ask for a new invitation.',
      status: 400,
    });
  }

  const owner = await findUserById(c.env.DB, invite.watching_user_id);
  if (!owner) {
    return apiError(c, {
      code: 'invalid_invite',
      error: 'Invalid or expired invite. Ask for a new invitation.',
      status: 400,
    });
  }

  return c.json({
    ok: true,
    partnership_id: invite.id,
    owner: {
      id: owner.id,
      email: owner.email,
      ...(owner.name ? { name: owner.name } : {}),
    },
  });
});

partners.post(
  '/partner/accept',
  authenticateWebSession(),
  validateZ('json', inviteTokenSchema),
  async (c) => {
    const userId = c.get('sub');
    const currentUser = await findUserById(c.env.DB, userId);
    const { token } = c.req.valid('json');

    if (!hasTokenPurpose(token, 'partner_invite')) {
      return apiError(c, {
        code: 'invalid_invite',
        error: 'Invalid or expired invite. Ask for a new invitation.',
        status: 400,
      });
    }

    const invite = await findPartnerByInviteTokenHash(c.env.DB, hashOpaqueToken(token));

    if (!currentUser || !invite) {
      return apiError(c, {
        code: 'invalid_invite',
        error: 'Invalid or expired invite. Ask for a new invitation.',
        status: 400,
      });
    }

    if (invite.status === 'accepted' && invite.watcher_user_id === userId) {
      return c.json({ id: invite.id });
    }

    if (invite.status !== 'pending') {
      return apiError(c, {
        code: 'invalid_invite',
        error: 'Invalid or expired invite. Ask for a new invitation.',
        status: 400,
      });
    }

    if (
      invite.invite_consumed_at ||
      !invite.invite_expires_at ||
      invite.invite_expires_at < Date.now()
    ) {
      return apiError(c, {
        code: 'invalid_invite',
        error: 'Invalid or expired invite. Ask for a new invitation.',
        status: 400,
      });
    }

    if (invite.watching_user_id === userId) {
      return apiError(c, {
        code: 'own_partner_invite',
        error: 'You cannot accept your own partner invite. Ask someone else to accept it.',
        status: 409,
      });
    }

    const existing = await findPartnerForOwnerAndUser(
      c.env.DB,
      invite.watching_user_id,
      userId,
      invite.id,
    );
    if (existing) {
      return apiError(c, {
        code: 'partnership_exists',
        error: 'A partnership with this person already exists. Check your Partners page.',
        status: 409,
      });
    }

    await acceptPartner(c.env.DB, {
      id: invite.id,
      watcherUserId: userId,
      watcherEmail: currentUser.email,
      updated_at: Date.now(),
    });
    if (invite.invite_token_id) {
      await endPartnerInvite(c.env.DB, invite.invite_token_id);
    }

    // API-025: the token was emailed to this address, so whoever holds it reads mail there.
    if (currentUser.email_verified !== 1 && currentUser.email === invite.watcher_email) {
      await confirmEmail(c, userId, currentUser.email);
    }

    const owner = await findUserById(c.env.DB, invite.watching_user_id);
    if (owner) {
      const acceptedEmail = renderPartnerAcceptedTemplate({
        partnerName: currentUser.name,
        partnerEmail: currentUser.email,
        appName: c.env.APP_NAME,
        appUrl: c.env.APP_URL,
      });
      await sendEmail({
        env: c.env,
        db: c.env.DB,
        kind: 'partner_accepted',
        recipient: owner.email,
        subject: acceptedEmail.subject,
        text: acceptedEmail.text,
        html: acceptedEmail.html,
        related_user_id: owner.id,
        related_partnership_id: invite.id,
        metadata: { acceptedBy: currentUser.email },
      });
    }

    return c.json({ id: invite.id });
  },
);

partners.get('/partner', authenticateWebSession(), async (c) => {
  const userId = c.get('sub');
  const currentUser = await findUserById(c.env.DB, userId);

  if (!currentUser) {
    return notFound(c);
  }

  const [owned, incoming] = await Promise.all([
    listOwnedPartners(c.env.DB, userId),
    listIncomingPartners(c.env.DB, userId),
  ]);

  return c.json({
    watching: serializeWatching(incoming),
    watchers: serializeWatchers(owned),
  });
});

partners.delete('/partner/:id', authenticateWebSession(), async (c) => {
  const userId = c.get('sub');
  const partnerId = c.req.param('id');
  // Settled rather than awaited together: a malformed ID rejects the first lookup, and the
  // response must not leave the second one running.
  const [partnershipResult, userResult] = await Promise.allSettled([
    findPartnerById(c.env.DB, partnerId),
    findUserById(c.env.DB, userId),
  ]);
  if (partnershipResult.status === 'rejected') throw partnershipResult.reason;
  if (userResult.status === 'rejected') throw userResult.reason;
  const partnership = partnershipResult.value;
  const currentUser = userResult.value;

  if (!partnership || !currentUser) {
    return notFound(c);
  }

  const canDelete =
    partnership.watching_user_id === userId ||
    partnership.watcher_user_id === userId ||
    (partnership.watcher_user_id === null && partnership.watcher_email === currentUser.email);

  if (!canDelete) {
    return notFound(c);
  }

  await deletePartnerById(c.env.DB, partnerId);

  // Only an accepted partnership has anything to tell the other side about;
  // a withdrawn or declined invite never gave them access.
  if (partnership.status === 'accepted') {
    try {
      const removedByOwner = partnership.watching_user_id === userId;
      const [owner, watcher] = await Promise.all([
        findUserById(c.env.DB, partnership.watching_user_id),
        partnership.watcher_user_id ? findUserById(c.env.DB, partnership.watcher_user_id) : null,
      ]);
      const recipient = removedByOwner
        ? { name: watcher?.name, email: partnership.watcher_email }
        : owner && { name: owner.name, email: owner.email };
      const other = removedByOwner
        ? owner && { name: owner.name, email: owner.email }
        : { name: watcher?.name ?? currentUser.name, email: partnership.watcher_email };
      if (recipient && other) {
        const removedEmail = renderPartnerRemovedTemplate({
          recipientName: recipient.name,
          otherName: other.name,
          otherEmail: other.email,
          forOwner: !removedByOwner,
          appName: c.env.APP_NAME,
          appUrl: c.env.APP_URL,
        });
        await sendEmail({
          env: c.env,
          db: c.env.DB,
          kind: 'partner_removed',
          recipient: recipient.email,
          subject: removedEmail.subject,
          text: removedEmail.text,
          html: removedEmail.html,
          related_user_id:
            (removedByOwner ? partnership.watcher_user_id : partnership.watching_user_id) ??
            undefined,
          related_partnership_id: partnership.id,
          metadata: { removedBy: currentUser.email },
        });
      }
    } catch (error) {
      console.error('failed to send partner-removed email', error);
    }
  }

  return c.body(null, 204);
});

export default partners;
