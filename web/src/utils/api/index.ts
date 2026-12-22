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

/** WEB-029: signs in with a passkey, with no email. */
export async function loginWithPasskey(): Promise<APIClient> {
  return new APIClient(await Session.fromPasskeyLogin());
}

/** WEB-030: creates an account with a new passkey and no password, and signs in to it. */
export async function signUpWithPasskey(
  proof: SignupProof,
  email: string,
  { name, newsletterOptIn = false }: { name?: string; newsletterOptIn?: boolean } = {},
): Promise<APIClient> {
  const session = await Session.fromPasskeySignup(proof, email, {
    ...(name ? { name } : {}),
    ...(newsletterOptIn ? { newsletter_opt_in: true } : {}),
    timezone: detectTimezone(),
  });
  return new APIClient(session);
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
