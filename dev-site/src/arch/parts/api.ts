// The API Worker, api/.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/api';
const src = 'api/src';
const lib = `${src}/lib`;
const routes = `${src}/routes`;
const test = 'api/test';

const requests = node(
  'requests',
  'Every request',
  'Versions, errors and who is asking.',
  [0, 0],
  'A request passes a few shared steps before it reaches its route. Middleware is the name for such a step.',
  [`${src}/index.ts`],
  {
    specs: ['API-001', 'API-003', 'API-004', 'API-005'],
    tests: [`${test}/routing.test.ts`, `${test}/errors.test.ts`],
    children: [
      node(
        'version',
        'Version check',
        'Turns away versions that are gone.',
        [0, 0],
        'A path can start with a version, such as /v1. Any version but the current one gets a 410 answer, which means gone.',
        [[`${src}/index.ts`, "app.use('/*', async (c, next)"]],
        { specs: ['API-005'] },
      ),
      node(
        'session',
        'findSession',
        'Turns a token into a person or device.',
        [1, 0],
        'A token is a long random string that proves who is asking. The database holds only a hash of it, a fingerprint that cannot be turned back into the token. Web and device tokens are separate kinds.',
        [[`${src}/middleware/auth.ts`, 'function findSession(']],
        { specs: ['API-003'], tests: [`${test}/auth.test.ts`, `${test}/device-auth.test.ts`] },
      ),
      node(
        'limits',
        'Rate limits',
        'Slows down a caller that asks too often.',
        [0, 1],
        'Some routes count requests for each network address, and others for each device or account.',
        [
          [`${src}/middleware/rate-limit.ts`, 'function rateLimitByIp('],
          [`${src}/middleware/rate-limit.ts`, 'function rateLimitByDevice('],
        ],
        { tests: [`${test}/rate-limit.test.ts`] },
      ),
      node(
        'errors',
        'onError',
        'One shape for every error.',
        [1, 1],
        'Errors thrown by any route end up here and are turned into a reply.',
        [[`${src}/index.ts`, 'app.onError(']],
        { specs: ['API-004'], tests: [`${test}/errors.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/requests`, [['version', 'session', 'then']]),
  },
);

const auth = node(
  'auth',
  'Accounts',
  'Sign up, sign in, passwords and keys.',
  [1, 0],
  [
    'The browser or app never sends the password itself. It derives two keys from it. One proves who you are, and the other unlocks your private key and stays on your machine.',
  ],
  [`${routes}/auth.ts`],
  {
    specs: ['API-008', 'API-009', 'API-010', 'API-016'],
    tests: [`${test}/auth-routes.test.ts`, `${test}/signup-login-edge-cases.test.ts`],
    children: [
      node(
        'signup-request',
        'POST /signup-request',
        'Sends the confirmation email.',
        [0, 0],
        'Checks that a person, not a script, filled in the form. It emails a link that lasts 24 hours. If the address already has an account, it emails that owner instead and gives the same answer.',
        [[`${routes}/auth.ts`, "auth.post('/signup-request'"]],
        { specs: ['API-009'] },
      ),
      node(
        'signup',
        'POST /signup',
        'Creates the account.',
        [1, 0],
        'Takes the token from the email link, stores a hash of the login key with the public and encrypted private keys, and signs the person in.',
        [[`${routes}/auth.ts`, "auth.post('/signup',"]],
        { specs: ['API-010'] },
      ),
      node(
        'material',
        'GET login-material',
        'The salt needed before signing in.',
        [0, 1],
        'A salt is random data mixed into the password. The browser needs it first. An unknown email gets a made up one, so nobody can learn who has an account.',
        [[`${routes}/auth.ts`, "auth.get('/user/login-material'"]],
        { specs: ['API-015'] },
      ),
      node(
        'login',
        'POST /login',
        'Checks the login key, starts a session.',
        [1, 1],
        'Checks the key against the stored hash and requires a confirmed email. The session token goes back in a cookie that page scripts cannot read.',
        [
          [`${routes}/auth.ts`, "auth.post('/login'"],
          [`${lib}/credentials.ts`, 'function verifyUserCredentials('],
        ],
        { specs: ['API-016'] },
      ),
      node(
        'reset',
        'Password reset',
        'New keys for a forgotten password.',
        [2, 1],
        'Nobody can recover the old private key without the old password, so a reset stores a new key pair.',
        [
          [`${routes}/auth.ts`, "'/password-reset',"],
          [`${routes}/auth.ts`, "auth.post('/password-reset/finalize'"],
        ],
        { specs: ['API-012', 'API-014'] },
      ),
      node(
        'password',
        'Change password',
        'Keeps the keys, locks them anew.',
        [2, 0],
        'The person knows the old password, so the browser can unlock the private key and lock it again with the new one.',
        [[`${routes}/auth.ts`, "'/user/password',"]],
        { specs: ['API-050'] },
      ),
      node(
        'delete',
        'DELETE /user',
        'Removes the account.',
        [3, 0],
        'Asks for the email address as confirmation, then deletes the user and the rows that belong to them.',
        [[`${routes}/auth.ts`, "auth.delete('/user'"]],
        { specs: ['API-021'] },
      ),
    ],
    edges: arrows(`${P}/auth`, [
      ['signup-request', 'signup', 'email link'],
      ['material', 'login', 'salt'],
    ]),
  },
);

const devices = node(
  'device-routes',
  'Device routes',
  'What devices may call, and managing them.',
  [2, 0],
  'Everything under /d takes a device token. The busiest is the batch upload. A batch is one encrypted file holding what a device recorded. The web app lists and removes devices through separate routes.',
  [`${routes}/device-only.ts`],
  {
    specs: ['API-028', 'API-034', 'API-038'],
    tests: [`${test}/batch-upload.test.ts`, `${test}/devices.test.ts`],
    children: [
      node(
        'register',
        'POST /d/device',
        'A device signs in.',
        [0, 0],
        'Checks the email and login key, then creates a device and its token. A device signing back in can be restored as the same one, and the people concerned get an email.',
        [[`${routes}/device-only.ts`, "deviceOnly.post('/device',"]],
        { specs: ['API-035'], tests: [`${test}/device-signback.test.ts`] },
      ),
      node(
        'settings',
        'buildDeviceSettings',
        'What a device is told to do.',
        [1, 0],
        'Builds the answer a device gets back: the public keys it should encrypt to, which features are on and any announcement.',
        [[`${routes}/device-only.ts`, 'function buildDeviceSettings(']],
        { specs: ['API-036'] },
      ),
      node(
        'post-batch',
        'POST /d/batch',
        'Stores a file and a row, sends alerts.',
        [1, 1],
        'Checks the device token and the form, writes the file to storage and the row to the database, sends any alert, and answers with fresh device settings.',
        [
          [`${routes}/device-only.ts`, "'/batch',"],
          [`${lib}/batch-url.ts`, 'export function batchObject'],
          [`${lib}/db.ts`, 'export async function createBatch'],
        ],
        {
          specs: ['API-038'],
          tests: [`${test}/batch-upload.test.ts`, `${test}/access-control.test.ts`],
        },
      ),
      node(
        'logout',
        'logOutDevice',
        'A device signs out.',
        [0, 1],
        'Ends the device’s sessions, marks the device as deleted and emails the people concerned.',
        [[`${routes}/device-only.ts`, 'export async function logOutDevice(']],
        { specs: ['API-037'], tests: [`${test}/device-logout.test.ts`] },
      ),
      node(
        'list',
        'GET /device',
        'The device list in the web app.',
        [2, 0],
        'Lists devices with a state: signed out, online if a batch arrived in the last 2 hours, or offline.',
        [[`${routes}/devices.ts`, "devices.get('/',"]],
        { specs: ['API-029'], tests: [`${test}/devices.test.ts`] },
      ),
      node(
        'remove',
        'DELETE /device/:id',
        'Removes a device and its files.',
        [2, 1],
        'Deletes the device, removes its stored files and sends email about it.',
        [[`${routes}/devices.ts`, "devices.delete('/:id'"]],
        { specs: ['API-031'], tests: [`${test}/devices.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/device-routes`, [
      ['register', 'settings', 'answers with'],
      ['post-batch', 'settings', 'answers with'],
    ]),
  },
);

const partners = node(
  'partners',
  'Partners',
  'Invite someone to see your activity.',
  [0, 1],
  'A partnership is one way: one person shares, the other watches. It starts with an emailed invite and counts once the other person accepts.',
  [`${routes}/partners.ts`],
  {
    specs: ['API-022', 'API-023', 'API-025'],
    tests: [`${test}/partners.test.ts`],
    children: [
      node(
        'invite',
        'POST /partner',
        'Sends an invite.',
        [0, 0],
        'Creates the partnership as pending and emails a link that lasts 7 days.',
        [[`${routes}/partners.ts`, "'/partner',"]],
        { specs: ['API-023'], tests: [`${test}/partners.test.ts`] },
      ),
      node(
        'accept',
        'POST /partner/accept',
        'The other person says yes.',
        [1, 0],
        'Marks the partnership as accepted. From then on the sharer’s devices also encrypt each batch key for this partner.',
        [[`${routes}/partners.ts`, "'/partner/accept',"]],
        { specs: ['API-025'] },
      ),
      node(
        'list',
        'GET /partner',
        'Who you watch and who watches you.',
        [0, 1],
        'Returns both directions in one answer.',
        [[`${routes}/partners.ts`, "partners.get('/partner',"]],
        { specs: ['API-026'] },
      ),
      node(
        'end',
        'DELETE /partner/:id',
        'Ends a partnership.',
        [1, 1],
        'Either side can end it.',
        [[`${routes}/partners.ts`, "partners.delete('/partner/:id'"]],
        { specs: ['API-027'] },
      ),
    ],
    edges: arrows(`${P}/partners`, [['invite', 'accept', 'email link']]),
  },
);

const data = node(
  'data-route',
  'Reading activity',
  'Lists the batches someone may see.',
  [1, 1],
  'Takes a web session. It answers with the batches of everyone who shares with this person, and only their own wrapped key for each. A wrapped key is the key to one batch, locked so only one person can open it.',
  [`${routes}/data.ts`],
  {
    specs: ['API-032', 'API-033'],
    tests: [`${test}/data.test.ts`],
    children: [
      node(
        'get-data',
        'GET /data',
        'New batches since a time.',
        [0, 0],
        'A batch with no wrapped key for the person asking is left out, so nobody is sent a file they cannot open.',
        [
          [`${routes}/data.ts`, "data.get('/'"],
          [`${lib}/access-keys.ts`, 'export function wrappedKeyForUser'],
          [`${lib}/db.ts`, 'export async function listVisibleOwnerIds'],
        ],
        {
          specs: ['API-033'],
          tests: [`${test}/data.test.ts`, `${test}/access-control.test.ts`],
        },
      ),
    ],
  },
);

const alerts = node(
  'alerts',
  'Alerts',
  'Emails partners about something urgent.',
  [2, 1],
  'The device decides what is urgent, because only the device can see it. The server only passes on the title and details it is given.',
  [`${lib}/tamper.ts`],
  {
    specs: ['API-038'],
    tests: [`${test}/notifications.test.ts`],
    children: [
      node(
        'notify',
        'notifyPartnersAboutRiskLog',
        'One email to each accepted partner.',
        [0, 0],
        'Looks up the partners who accepted, and sends each one an email.',
        [[`${lib}/tamper.ts`, 'export async function notifyPartnersAboutRiskLog']],
        { specs: ['API-038'], tests: [`${test}/notifications.test.ts`] },
      ),
      node(
        'device-emails',
        'sendDeviceEmails',
        'News about a device.',
        [1, 0],
        'Emails the owner and then each accepted partner when something happens to a device, such as a sign out.',
        [[`${lib}/device-emails.ts`, 'export async function sendDeviceEmails(']],
        { specs: ['API-037'] },
      ),
    ],
  },
);

const locked = node(
  'locked',
  'Locked passwords',
  'Passwords a partner can see you open.',
  [0, 2],
  'A person can store a password, such as for a blocked site, encrypted so only they can open it. Opening it for the first time emails their partners.',
  [`${routes}/locked-password.ts`],
  {
    specs: ['API-043'],
    tests: [`${test}/locked-password.test.ts`],
    children: [
      node(
        'store',
        'POST /locked-password',
        'Saves an encrypted password.',
        [0, 0],
        'Stores the encrypted value as sent. The server cannot read it.',
        [[`${routes}/locked-password.ts`, "'/',"]],
        { specs: ['API-043'] },
      ),
      node(
        'reveal',
        'POST reveal',
        'Returns it and tells the partners.',
        [1, 0],
        'The first time, it records when the password was opened and emails the partners once.',
        [[`${routes}/locked-password.ts`, "lockedPasswords.post('/:id/reveal'"]],
        { specs: ['API-046'] },
      ),
    ],
    edges: arrows(`${P}/locked`, [['store', 'reveal', 'later']]),
  },
);

const jobs = node(
  'jobs',
  'Scheduled jobs',
  'Summaries each hour, cleanup each day.',
  [1, 2],
  'Cloudflare calls the Worker on a timer. One job runs every hour and one every day.',
  [`${src}/index.ts`, `${src}/crons.ts`],
  {
    specs: ['API-051', 'API-057'],
    tests: [`${test}/scheduler.test.ts`, `${test}/retention.test.ts`],
    children: [
      node(
        'scheduled',
        'scheduled',
        'Picks the job for this timer.',
        [0, 0],
        'The daily timer removes old rows and saves the day’s counts. The hourly timer sends the summaries that are due and removes expired tokens and sessions.',
        [[`${src}/index.ts`, 'scheduled(controller: ScheduledController']],
      ),
      node(
        'digests',
        'runNotificationSchedule',
        'Sends the summaries that are due.',
        [1, 0],
        'Groups partnerships by the person watching, finds whose local morning it is and emails each a daily or weekly summary. One failure does not stop the rest.',
        [[`${lib}/scheduler.ts`, 'export async function runNotificationSchedule(']],
        { specs: ['API-057'], tests: [`${test}/scheduler.test.ts`] },
      ),
      node(
        'prune',
        'pruneExpiredBatches',
        'Deletes old batch rows.',
        [0, 1],
        'Removes the rows of batches older than 30 days. File storage deletes the files by itself.',
        [[`${lib}/retention.ts`, 'export async function pruneExpiredBatches(']],
        { tests: [`${test}/retention.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/jobs`, [
      ['scheduled', 'digests', 'hourly'],
      ['scheduled', 'prune', 'daily'],
    ]),
  },
);

const admin = node(
  'admin',
  'Admin and flags',
  'Counts, switches and announcements.',
  [2, 2],
  [
    'A few routes only for the people who run Virtue. They show counts, turn features on for some users and publish announcements. None of them can read anyone’s activity.',
  ],
  [`${routes}/admin.ts`],
  {
    specs: ['API-051', 'API-061'],
    tests: [`${test}/admin.test.ts`, `${test}/feature-flags.test.ts`],
    children: [
      node(
        'guard',
        'requireAdmin',
        'Turns everyone else away.',
        [0, 0],
        'Runs after the session check and answers 403, meaning forbidden, to anyone who is not an admin.',
        [[`${src}/middleware/admin.ts`, 'function requireAdmin(']],
        { specs: ['API-051'] },
      ),
      node(
        'query',
        'runReadOnlyQuery',
        'A question to the database.',
        [1, 0],
        'Allows one query that only reads. It refuses one that would read through the whole batch table, unless the caller asks for that.',
        [[`${lib}/admin-queries.ts`, 'export async function runReadOnlyQuery(']],
        { specs: ['API-055'], tests: [`${test}/admin.test.ts`] },
      ),
      node(
        'analytics',
        'snapshotAnalytics',
        'Saves one set of counts a day.',
        [0, 1],
        'Counts things such as users and devices and stores the result for the day.',
        [[`${lib}/analytics.ts`, 'export async function snapshotAnalytics(']],
        { specs: ['API-053'], tests: [`${test}/analytics.test.ts`] },
      ),
      node(
        'flags',
        'enabledFeatureFlags',
        'Which new features a user gets.',
        [1, 1],
        'A feature flag is a switch for something new. A user gets it if set by name, or if they fall inside the chosen percentage.',
        [
          [`${lib}/feature-flags.ts`, 'export async function enabledFeatureFlags('],
          [`${lib}/feature-flags.ts`, 'export async function flagBucket('],
        ],
        { specs: ['API-061'], tests: [`${test}/feature-flags.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/admin`, [['guard', 'query', 'admins only']]),
  },
);

export const apiNode: Node = node(
  'api',
  'API',
  'Accounts, devices, partners and batches.',
  [0, 0],
  'One Cloudflare Worker, which is a small program that Cloudflare runs when a request arrives. It does nearly all its work inside a request, and the rest in an hourly and a daily job.',
  [`${src}/index.ts`],
  {
    specs: ['API-001', 'API-003', 'API-038'],
    docs: [
      { label: 'API architecture', file: 'api/architecture.md' },
      { label: 'API spec', file: 'api/SPEC.md' },
    ],
    children: [requests, auth, devices, partners, data, alerts, locked, jobs, admin],
    edges: arrows(P, [
      ['requests', 'auth', 'routes to'],
      ['device-routes', 'alerts', 'urgent events'],
    ]),
  },
);
