import { encodeBase64 } from './encoding';
import type { findUserById, listIncomingPartners, listOwnedPartners } from './db';

type UserRow = NonNullable<Awaited<ReturnType<typeof findUserById>>>;
type IncomingPartnerRow = Awaited<ReturnType<typeof listIncomingPartners>>[number];
type OwnedPartnerRow = Awaited<ReturnType<typeof listOwnedPartners>>[number];

// `featureFlags` comes from enabledFeatureFlags (API-061), which needs the
// flag table and so can't run here.
export function serializeUser(user: UserRow, featureFlags: string[], passkeys: unknown[]) {
  return {
    id: user.id,
    email: user.email,
    email_verified: user.email_verified === 1,
    email_bounced_at: user.email_bounced_at,
    created_at: user.created_at,
    settings: user.settings,
    ...(user.name ? { name: user.name } : {}),
    ...(user.pub_key ? { pub_key: encodeBase64(user.pub_key) } : {}),
    ...(user.encrypted_priv_key
      ? { encrypted_priv_key: encodeBase64(user.encrypted_priv_key) }
      : {}),
    ...(user.xwing_pub_key ? { xwing_pub_key: encodeBase64(user.xwing_pub_key) } : {}),
    ...(user.encrypted_xwing_priv_key
      ? { encrypted_xwing_priv_key: encodeBase64(user.encrypted_xwing_priv_key) }
      : {}),
    dns_filter_domain: user.dns_filter_domain,
    feature_flags: featureFlags,
    has_password: user.has_password === 1,
    passkeys,
  };
}

export function serializeWatching(incoming: IncomingPartnerRow[]) {
  return incoming.map((partner) => ({
    id: partner.id,
    user: {
      id: partner.watching_user_id,
      email: partner.watching_user_email,
      ...(partner.watching_user_name ? { name: partner.watching_user_name } : {}),
    },
    status: partner.status,
    created_at: partner.created_at,
    ...(partner.accepted_at != null ? { accepted_at: partner.accepted_at } : {}),
  }));
}

export function serializeWatchers(owned: OwnedPartnerRow[]) {
  return owned.map((partner) => ({
    id: partner.id,
    user: {
      ...(partner.watcher_id ? { id: partner.watcher_id } : {}),
      email: partner.watcher_email,
      ...(partner.watcher_name ? { name: partner.watcher_name } : {}),
    },
    status:
      partner.status === 'pending' && partner.invite_bounced ? 'invite_failed' : partner.status,
    created_at: partner.created_at,
    ...(partner.accepted_at != null ? { accepted_at: partner.accepted_at } : {}),
  }));
}
