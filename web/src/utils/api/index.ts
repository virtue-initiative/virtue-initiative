import { api } from './api';
import { APIClient } from './client';
import { Session, type SignupProof } from './session';

export async function login(email: string, password: string): Promise<APIClient> {
  const session = await Session.fromLogin(email, password);
  return new APIClient(session);
}

function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Creates an account and signs in to it (WEB-030, WEB-031). */
export async function signUp(
  proof: SignupProof,
  password: string,
  { name, newsletterOptIn = false }: { name?: string; newsletterOptIn?: boolean } = {},
): Promise<APIClient> {
  const session = await Session.fromSignup(proof, password, {
    ...(name ? { name } : {}),
    ...(newsletterOptIn ? { newsletter_opt_in: true } : {}),
    timezone: detectTimezone(),
  });
  return new APIClient(session);
}

export {
  APIProvider,
  useAPIContext,
  useSetAPIClient,
  useUser,
  usePartners,
  useDevices,
  usePasswords,
} from './hooks';

export { APIClient } from './client';
export type { LogQueryResult } from './client';
export type { User, Device, WatcherPartner, WatchingPartner, LockedPassword } from './api';
export { api, describeError, errorCode, SERVER_ERROR_MESSAGE } from './api';
