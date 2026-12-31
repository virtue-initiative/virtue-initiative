// The web app, web/.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'partner/web';
const u = 'web/src/utils';
const api = `${u}/api`;
const cache = `${u}/cache`;
const pages = 'web/src/pages';
const worker = `${cache}/worker.ts`;
const session = `${api}/session.ts`;
const crypto = `${api}/crypto.ts`;

const signIn = node(
  'session',
  'Sign in and keys',
  'Holds who you are and your keys.',
  [0, 0],
  'Signing in turns the password into two keys in the browser. One proves who you are. The other unlocks your private key, which opens your activity and what others share with you.',
  [session],
  {
    specs: ['WEB-004'],
    tests: [`${api}/session.test.ts`],
    children: [
      node(
        'derive',
        'derivePasswordMaterial',
        'Password in, two keys out.',
        [0, 0],
        'Runs Argon2id, a deliberately slow function, and then splits the result into the login key and the wrapping key. The Rust core does the same, byte for byte.',
        [[crypto, 'export async function derivePasswordMaterial(']],
        { specs: ['WEB-004'], tests: [`${api}/vectors.test.ts`] },
      ),
      node(
        'from-login',
        'Session.fromLogin',
        'Signs in.',
        [1, 0],
        'Fetches the salt, derives the keys, logs in and unlocks the private keys. It also clears a log cache left by another person.',
        [[session, 'static async fromLogin(']],
        { specs: ['WEB-004', 'WEB-029'], tests: [`${api}/session.test.ts`] },
      ),
      node(
        'restore',
        'Session.restore',
        'Picks up after a reload.',
        [2, 0],
        'Uses the session cookie and the saved wrapping key, so a reload does not ask for the password.',
        [[session, 'static async restore(']],
        { specs: ['WEB-004'] },
      ),
      node(
        'new-account',
        'newAccountMaterial',
        'Makes the keys of a new account.',
        [0, 1],
        'Picks a random salt, derives the two keys from the password, and makes two new key pairs. The private halves are encrypted before they leave the browser. A password reset uses this too.',
        [
          [session, 'export async function newAccountMaterial('],
          [session, 'export async function newAccountKeys('],
        ],
        { specs: ['WEB-031', 'WEB-004'], tests: [`${api}/session.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/session`, [
      ['derive', 'from-login', 'keys'],
      ['derive', 'new-account', 'keys'],
    ]),
  },
);

const client = node(
  'api-client',
  'API client',
  'Every call to the server.',
  [1, 0],
  'Pages never call the server themselves. They go through one client, which also keeps the log cache signed in.',
  [`${api}/api.ts`, `${api}/client.ts`],
  {
    specs: ['WEB-025', 'WEB-071'],
    tests: [`${api}/api.test.ts`, `${api}/client.test.ts`],
    children: [
      node(
        'provider',
        'APIProvider',
        'Gives pages the client.',
        [0, 0],
        'Restores the session when the app opens and shares the client with every page.',
        [[`${api}/hooks.tsx`, 'export function APIProvider(']],
      ),
      node(
        'client',
        'queryLogs',
        'How a page asks for activity.',
        [1, 0],
        'A page asks for a person, a device and a stretch of time. The log cache answers more than once, as more batches are opened.',
        [[`${api}/client.ts`, 'queryLogs(query: LogQuery']],
        { specs: ['WEB-040'] },
      ),
      node(
        'req',
        'req',
        'One request and its errors.',
        [2, 0],
        'Sends a request with the cookie. An expired session signs the person out, and a server error shows a plain message.',
        [[`${api}/api.ts`, 'async function req<T>(']],
        { specs: ['WEB-006', 'WEB-071'], tests: [`${api}/api.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/api-client`, [
      ['provider', 'client', 'shares'],
      ['client', 'req', 'calls'],
    ]),
  },
);

const logCache = node(
  'cache',
  'Log cache',
  'Downloads new batches, keeps the results.',
  [1, 1],
  'A worker, a script running beside the page, owns a SQLite database inside the browser. It answers from what it has, fetches what is new and decrypts 24 batches at a time. One open tab owns the database and the others ask it.',
  [worker, `${cache}/client.ts`],
  {
    specs: ['WEB-013', 'WEB-014', 'WEB-018'],
    tests: [`${cache}/decryption.test.ts`, `${cache}/client.test.ts`],
    children: [
      node(
        'leader',
        'Which tab leads',
        'Only one tab may open the database.',
        [0, 0],
        'Tabs compete for a browser lock. The winner starts the worker, and the rest send it their questions. A leader that goes silent loses the lock.',
        [
          [`${cache}/client.ts`, 'function requestLeadership('],
          [`${cache}/client.ts`, 'function becomeLeader('],
        ],
        { specs: ['WEB-014'], tests: [`${cache}/client.test.ts`] },
      ),
      node(
        'open',
        'openDatabase',
        'Opens the database in the browser.',
        [1, 0],
        'The database is stored in private storage that the browser gives each site.',
        [[worker, 'async function openDatabase(']],
        { specs: ['WEB-013'] },
      ),
      node(
        'schema',
        'findSchemaDrift',
        'Are the tables still the right shape?',
        [2, 0],
        'When a new version of the app expects other tables, the cache is thrown away and built again.',
        [[`${cache}/schema.ts`, 'export function findSchemaDrift(']],
        { specs: ['WEB-015'], tests: [`${cache}/schema.test.ts`] },
      ),
      node(
        'sync',
        'createRowSync',
        'Asks the server for what is new.',
        [1, 1],
        'Fetches rows since the last time. It skips the trip if it synced within the last minute, unless you refresh.',
        [[`${cache}/sync.ts`, 'export function createRowSync(']],
        { specs: ['WEB-013'], tests: [`${cache}/sync.test.ts`] },
      ),
      node(
        'fetch-decrypt',
        'fetchAndDecrypt',
        'One full sync, newest batches first.',
        [2, 1],
        'Fetches the new rows, decrypts whatever is not decrypted yet and sends results to the page as they come. A batch that cannot be decrypted is marked and not tried again. A network failure is tried again next time.',
        [[worker, 'async function fetchAndDecrypt(']],
        { specs: ['WEB-013', 'WEB-018'], tests: [`${cache}/decryption.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/cache`, [
      ['leader', 'open', 'leader only'],
      ['open', 'schema', 'checks'],
      ['sync', 'fetch-decrypt', 'new rows'],
    ]),
  },
);

const decrypt = node(
  'decrypt',
  'Decryption',
  'Opens a batch: the core in reverse.',
  [2, 1],
  'Undoes each step the core did, in reverse. The two are written separately in Rust and TypeScript, and shared test vectors, sample inputs with known results, keep them in step.',
  [crypto, `${api}/batch-materializer.ts`],
  {
    specs: ['WEB-016', 'BATCH-002', 'BATCH-005', 'BATCH-008'],
    tests: [`${api}/crypto.test.ts`],
    docs: [{ label: 'Contracts between components', file: 'docs/contracts.md' }],
    children: [
      node(
        'flatten',
        'decryptAndFlattenBatch',
        'Downloads, decrypts, unpacks, lists events.',
        [0, 0],
        'Turns one encrypted file into a list of events that the pages can show.',
        [[`${api}/batch-materializer.ts`, 'export async function decryptAndFlattenBatch']],
        { specs: ['BATCH-002', 'BATCH-003', 'WEB-016'], tests: [`${cache}/decryption.test.ts`] },
      ),
      node(
        'unwrap',
        'unwrapBatchKey',
        'Opens the batch key with your private key.',
        [1, 0],
        'Tells the kind of key from its length, and opens it with the matching private key.',
        [[crypto, 'export async function unwrapBatchKey']],
        { specs: ['BATCH-005'], tests: [`${api}/crypto.test.ts`] },
      ),
      node(
        'batch',
        'decryptBatch',
        'Decrypts the file.',
        [1, 1],
        'Reads the nonce, a number used once, from the start of the file and decrypts the rest with the batch key.',
        [[crypto, 'export async function decryptBatch(']],
        { specs: ['BATCH-002'], tests: [`${api}/crypto.test.ts`] },
      ),
      node(
        'gzip',
        'decompressGzip',
        'Unpacks the result.',
        [0, 1],
        'The core compresses a batch before encrypting it. This reverses that.',
        [[crypto, 'export async function decompressGzip(']],
        { specs: ['BATCH-002'] },
      ),
    ],
    edges: arrows(`${P}/decrypt`, [
      ['flatten', 'unwrap', '1. key'],
      ['flatten', 'batch', '2. decrypt'],
      ['flatten', 'gzip', '3. unpack'],
    ]),
  },
);

const logs = node(
  'logs',
  'Logs page',
  'Shows the screenshots and events.',
  [0, 1],
  'A gallery and a list of everything recorded, with filters for the person, the device, the day and the kind of event.',
  [`${pages}/Logs/index.tsx`],
  {
    specs: ['WEB-038', 'WEB-042', 'WEB-043'],
    tests: [`${pages}/Logs/logs.test.tsx`],
    children: [
      node(
        'page',
        'Filtering',
        'Narrows the events to what you chose.',
        [0, 0],
        'The Logs page asks the cache for events. It then keeps the ones that match the week, the kind of event and the concern level.',
        [[`${pages}/Logs/index.tsx`, 'const items = useMemo(']],
        { specs: ['WEB-039'], tests: [`${pages}/Logs/logs.test.tsx`] },
      ),
      node(
        'gallery',
        'LogsGallery',
        'The screenshots, in rows.',
        [1, 0],
        'Each image is read from the local database only when it is about to be shown.',
        [
          [`${pages}/Logs/LogsGallery.tsx`, 'export function LogsGallery'],
          [`${pages}/Logs/shared.tsx`, 'export function EventImage'],
        ],
        { specs: ['WEB-042'], tests: [`${pages}/Logs/logs.test.tsx`] },
      ),
      node(
        'list',
        'LogsList',
        'Every event, one to a line.',
        [0, 1],
        'The same events as a list.',
        [[`${pages}/Logs/LogsList.tsx`, 'export function LogsList(']],
        { specs: ['WEB-043'], tests: [`${pages}/Logs/logs.test.tsx`] },
      ),
    ],
    edges: arrows(`${P}/logs`, [
      ['page', 'gallery', 'events'],
      ['page', 'list', 'events'],
    ]),
  },
);

const report = node(
  'report',
  'Report page',
  'A summary of a stretch of time.',
  [0, 2],
  'Sums up one person’s recent activity, worked out in the browser from the decrypted events.',
  [`${pages}/Report/index.tsx`],
  {
    specs: ['WEB-045'],
    tests: [`${pages}/Report/report.test.tsx`, `${pages}/Report/report-model.test.ts`],
    children: [
      node(
        'window',
        'reportWindow',
        'Which days the report covers.',
        [0, 0],
        'A day report covers one date. A week report covers the seven days ending on it.',
        [[`${pages}/Report/report-model.ts`, 'export function reportWindow(']],
        { specs: ['WEB-045'], tests: [`${pages}/Report/report-model.test.ts`] },
      ),
      node(
        'build',
        'buildReport',
        'Turns events into numbers.',
        [1, 0],
        'Takes the list of events and works out what the page shows.',
        [[`${pages}/Report/report-model.ts`, 'export function buildReport(']],
        { specs: ['WEB-045'], tests: [`${pages}/Report/report-model.test.ts`] },
      ),
      node(
        'explain',
        'explainAlert',
        'Says what an alert means.',
        [2, 0],
        'Turns each kind of alert into a plain sentence or two.',
        [[`${pages}/Report/report-model.ts`, 'export function explainAlert(']],
        { tests: [`${pages}/Report/report-model.test.ts`] },
      ),
    ],
    edges: arrows(`${P}/report`, [['window', 'build', 'period']]),
  },
);

const partners = node(
  'partners',
  'Partners pages',
  'Invite, accept and remove partners.',
  [2, 0],
  'Shows who you watch and who watches you, and handles an invite link.',
  [`${pages}/Partners/index.tsx`],
  {
    specs: ['WEB-049', 'WEB-053'],
    tests: [`${pages}/Partners/partners.test.tsx`],
    children: [
      node(
        'list',
        'Partners',
        'The two lists.',
        [0, 0],
        'One card for each partner, including invites not yet accepted.',
        [[`${pages}/Partners/index.tsx`, 'export function Partners()']],
        { specs: ['WEB-050', 'WEB-051', 'WEB-052'] },
      ),
      node(
        'accept',
        'InviteAccept',
        'Where the emailed link lands.',
        [1, 0],
        'Checks the invite, accepts it and asks a first time partner how often to get email.',
        [[`${pages}/InviteAccept/index.tsx`, 'export function InviteAccept()']],
        { specs: ['WEB-053'] },
      ),
    ],
  },
);

const devices = node(
  'devices',
  'Devices page',
  'The first page after sign in.',
  [1, 2],
  'Lists devices with their state, and lets you rename or remove them.',
  [`${pages}/Devices/index.tsx`],
  {
    specs: ['WEB-034'],
    tests: [`${pages}/Devices/devices.test.tsx`],
    children: [
      node(
        'page',
        'Devices',
        'Lists the devices.',
        [0, 0],
        'Shows the devices and a button that explains how to add one.',
        [[`${pages}/Devices/index.tsx`, 'export function Devices()']],
        { specs: ['WEB-034', 'WEB-036'] },
      ),
      node(
        'card',
        'Saving a device',
        'Rename it or change its DNS check.',
        [1, 0],
        'Sends only what changed. Turning the DNS check off is confirmed in a second dialog first. That check notices when a device’s web filter stops blocking.',
        [[`${pages}/Devices/index.tsx`, 'async function save(']],
        { specs: ['WEB-037'], tests: [`${pages}/Devices/devices.test.tsx`] },
      ),
    ],
    edges: arrows(`${P}/devices`, [['page', 'card', 'edit']]),
  },
);

const account = node(
  'account',
  'Account pages',
  'Sign up, settings and locked passwords.',
  [2, 2],
  'The forms for signing up and in, changing settings and keeping locked passwords.',
  [`${pages}/Auth/index.tsx`, `${pages}/Settings/index.tsx`],
  {
    specs: ['WEB-028', 'WEB-058', 'WEB-054'],
    tests: [
      `${pages}/Auth/auth.test.tsx`,
      `${pages}/Settings/settings.test.tsx`,
      `${pages}/Passwords/passwords.test.tsx`,
    ],
    children: [
      node(
        'auth',
        'Sign in forms',
        'Sign in, sign up and reset.',
        [0, 0],
        'One component serves every form. This function runs when a form is sent.',
        [[`${pages}/Auth/index.tsx`, 'async function handleSubmit(']],
        { specs: ['WEB-029', 'WEB-030', 'WEB-032'], tests: [`${pages}/Auth/auth.test.tsx`] },
      ),
      node(
        'settings',
        'Settings',
        'Email, password and deletion.',
        [1, 0],
        'Changing the password and deleting the account are two of the things this page does.',
        [
          [`${pages}/Settings/index.tsx`, 'function changePassword('],
          [`${pages}/Settings/index.tsx`, 'function deleteAccountConfirmed('],
        ],
        { specs: ['WEB-058'], tests: [`${pages}/Settings/settings.test.tsx`] },
      ),
      node(
        'passwords',
        'Passwords',
        'Locked passwords.',
        [2, 0],
        'Encrypts a password in the browser with your own public key before saving it, and opens it again on request.',
        [[`${pages}/Passwords/index.tsx`, 'export function Passwords()']],
        { specs: ['WEB-055', 'WEB-056'], tests: [`${pages}/Passwords/passwords.test.tsx`] },
      ),
    ],
  },
);

export const webNode: Node = node(
  'web',
  'Web app',
  'Decrypts activity and shows it.',
  [0, 0],
  'A Preact app at app.virtueinitiative.org. People manage their devices and partners here, and partners read activity here. Decryption happens in the browser, once for each batch, and the result is kept in a small local database.',
  ['web/src/index.tsx'],
  {
    specs: ['WEB-001', 'WEB-016', 'WEB-013'],
    docs: [
      { label: 'Web app architecture', file: 'web/architecture.md' },
      { label: 'Web app spec', file: 'web/SPEC.md' },
    ],
    children: [signIn, client, partners, logs, logCache, decrypt, report, devices, account],
    edges: arrows(P, [
      ['session', 'api-client', 'signs in'],
      ['api-client', 'cache', 'queries'],
      ['cache', 'decrypt', 'each batch'],
      ['cache', 'logs', 'events'],
      ['logs', 'report', 'same data'],
    ]),
  },
);
