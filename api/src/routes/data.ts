import { Hono } from 'hono';
import { z } from 'zod';
import { authenticateWebSession } from '../middleware/auth';
import {
  findUserById,
  listPasskeys,
  listBatches,
  listIncomingPartners,
  listOwnedPartners,
  listVisibleOwnerIds,
} from '../lib/db';
import { wrappedKeyForUser } from '../lib/access-keys';
import { batchObject } from '../lib/batch-url';
import { enabledFeatureFlags } from '../lib/feature-flags';
import { serializePasskey } from '../lib/passkeys';
import { serializeUser, serializeWatchers, serializeWatching } from '../lib/serializers';
import { validateZ } from '../middleware/validation';
import { Env, Variables } from '../types/bindings';
import { notFound } from '../lib/errors';

const data = new Hono<{ Bindings: Env; Variables: Variables }>();

const listDataSchema = z.object({
  since: z.coerce.number().int().nonnegative().optional().default(0),
});

data.get('/', authenticateWebSession(), validateZ('query', listDataSchema), async (c) => {
  const userId = c.get('sub');
  const { since } = c.req.valid('query');

  const [user, ownerIds, owned, incoming, passkeys] = await Promise.all([
    findUserById(c.env.DB, userId),
    listVisibleOwnerIds(c.env.DB, userId),
    listOwnedPartners(c.env.DB, userId),
    listIncomingPartners(c.env.DB, userId),
    listPasskeys(c.env.DB, userId),
  ]);

  if (!user) {
    return notFound(c);
  }

  const [batches, featureFlags] = await Promise.all([
    listBatches(c.env.DB, ownerIds, { since }),
    enabledFeatureFlags(c.env.DB, user.id, user.feature_flags),
  ]);

  return c.json({
    batches: batches
      .map((batch) => {
        const encryptedKey = wrappedKeyForUser(batch.access_keys, userId, batch.id);
        if (!encryptedKey) {
          return null;
        }

        return {
          user_id: batch.user_id,
          device_id: batch.device_id,
          id: batch.id,
          start_time: batch.start_time,
          end_time: batch.end_time,
          version: batch.version,
          url: batchObject(c.env, batch).url,
          encrypted_key: encryptedKey,
          created_at: batch.created_at,
        };
      })
      .filter((item) => item !== null),
    user: serializeUser(user, featureFlags, passkeys.map(serializePasskey)),
    watching: serializeWatching(incoming),
    watchers: serializeWatchers(owned),
  });
});

export default data;
