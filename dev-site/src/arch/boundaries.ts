// The boundaries between the parts: every call that crosses one, who makes it, who answers it,
// and the types on each side. scripts/check-arch.ts fails when the API serves a route that is not
// listed here, and when an arrow between two parts has no boundary.
import type { CodeRef } from './types';

export type Call = {
  /** Unique within its boundary. */
  id: string;
  /** For HTTP, the method and the route exactly as the server declares it. */
  name: string;
  text: string;
  /** Who may make it. */
  who?: string;
  /** The boxes at each end. A module stands for all the code in it. */
  from: string[];
  to: string[];
  /** The types that cross. Where each side has its own, both are listed. */
  send?: CodeRef[];
  reply?: CodeRef[];
  specs?: string[];
};

export type Boundary = {
  id: string;
  name: string;
  /** The two parts. The first one starts the calls. */
  from: string;
  to: string;
  /** The arrow between the parts that opens this, when it joins different boxes. */
  edge?: [from: string, to: string];
  /** How the two sides talk, in a few words. */
  how: string;
  body: string[];
  /** What has to match on both sides, and what keeps it that way. */
  agree: string;
  specs?: string[];
  docs?: { label: string; file: string }[];
  why?: { text: string; decision: string };
  /** `labels` name what `send` and `reply` show, where those words do not fit. */
  groups: { name: string; labels?: [send: string, reply: string]; calls: Call[] }[];
};

type Ref = [file: string, find: string];
type Rest = { who?: string; send?: Ref[]; reply?: Ref[]; specs?: string[] };

const refs = (list?: Ref[]): CodeRef[] | undefined => list?.map(([file, find]) => ({ file, find }));

function call(
  id: string,
  name: string,
  from: string | string[],
  to: string | string[],
  text: string,
  { send, reply, ...rest }: Rest = {},
): Call {
  return {
    id,
    name,
    text,
    from: [from].flat(),
    to: [to].flat(),
    ...rest,
    send: refs(send),
    reply: refs(reply),
  };
}

const core = 'device/core';
const apps = 'device/apps';
const api = 'server/api';
const web = 'partner/web';

const rust = 'client/core/src/api.rs';
const model = 'client/core/src/model.rs';
const request = 'client/core/src/request.rs';
const platform = 'client/core/src/platform.rs';
const device = 'api/src/routes/device-only.ts';
const db = 'api/src/lib/db.ts';

/** A schema in shared-web/types.ts, which the API and the web app both import. */
const shared = (name: string): Ref => ['shared-web/types.ts', `export const ${name} = `];
const settings: Ref[] = [
  [device, 'async function buildDeviceSettings('],
  [rust, 'struct DeviceSettingsResponse'],
];

const signedIn = { who: 'Signed in' };
const anyone = { who: 'Anyone' };
const admin = { who: 'Admins' };
const aDevice = { who: 'A signed in device' };

const newsletter = 'server/donate/newsletter';

export const BOUNDARIES: Boundary[] = [
  {
    id: 'apps-core',
    name: 'Client apps and the Rust core',
    from: apps,
    to: core,
    how: 'Function calls and JSON inside one computer',
    body: [
      'Each app is written in the language of its platform, and the core is in Rust. They meet in two places. The core asks the app for things that only the platform can do, such as a screenshot. The app asks the core for everything else, such as signing in.',
      'A request is a small piece of JSON, and so is the reply. Swift, C# and Kotlin pass it to a Rust function. On Linux and macOS it then goes to the background program over a socket, which is a private connection between two programs on one computer.',
    ],
    agree:
      'The names and fields of each request are the same in Rust, Swift, C# and Kotlin. The app and the background program can also be different versions for a while after an update, so the core has rules for a reply it does not know.',
    specs: ['CORE-007', 'CORE-030', 'CORE-025', 'CORE-032', 'CLIENT-018'],
    groups: [
      {
        name: 'The app asks the core',
        calls: [
          call(
            'request',
            'Request and Reply',
            [
              `${apps}/linux/request`,
              `${apps}/macos/bridge`,
              `${apps}/windows/bridge`,
              `${apps}/android/bridge`,
              `${apps}/ios/app-request`,
            ],
            `${core}/requests/handle`,
            'Every action in an app is one of these requests: sign in, sign out, status, stop, resume and a few more. The core answers each one with one reply.',
            {
              send: [[request, 'pub enum Request']],
              reply: [
                [request, 'pub enum Reply'],
                [request, 'pub struct ErrorReply'],
              ],
              specs: ['CORE-030', 'CORE-031'],
            },
          ),
          call(
            'socket',
            'The same, over a socket',
            [`${apps}/linux/request`, `${apps}/macos/native`],
            `${core}/requests/socket`,
            'On Linux and macOS the window and the background program are separate. The request goes over a Unix socket, one line of JSON at a time.',
            { specs: ['CORE-025'] },
          ),
        ],
      },
      {
        name: 'The core asks the app',
        labels: ['What the app must provide', ''],
        calls: [
          call(
            'take-screenshot',
            'take_screenshot',
            `${core}/screenshot/capture`,
            [
              `${apps}/hooks/take-screenshot`,
              `${apps}/linux/capture`,
              `${apps}/macos/capture`,
              `${apps}/windows/capture`,
              `${apps}/android/capture`,
            ],
            'The core decides when, and the app takes the picture. The core gets raw pixels, or an error that says why there are none.',
            { send: [[platform, 'pub trait ScreenshotHooks']], specs: ['CORE-003', 'CLIENT-018'] },
          ),
          call(
            'clocks',
            'Clocks and sign-in times',
            `${core}/lifecycle/tick`,
            `${apps}/hooks/lifecycle-hooks`,
            'The tamper checks need to know whether the computer was asleep, and when the person last signed in to it. Only the platform knows that.',
            { send: [[platform, 'pub trait LifecycleHooks']], specs: ['CORE-002'] },
          ),
          call(
            'report',
            'platform_details and recent_logs',
            `${core}/requests`,
            apps,
            'For a bug report, the app says what system it runs on and hands over its recent logs. The core removes private details from the logs first.',
            { send: [[platform, 'pub trait ReportHooks']], specs: ['CORE-030'] },
          ),
        ],
      },
    ],
  },
  {
    id: 'core-api',
    name: 'The Rust core and the API',
    from: core,
    to: api,
    how: 'HTTPS, with JSON',
    body: [
      'This is everything a device says to the server. Routes that start with /d belong to devices. A device signs in once with a password and gets a token of its own, which can upload but can never read activity.',
      'The server never calls a device. It puts new settings in its answers instead, so a device learns about a new partner the next time it uploads.',
    ],
    agree:
      'Rust and TypeScript each write these shapes out by hand, so both sides are shown below. Old apps stay installed for a long time, so the API has to go on accepting what they send.',
    specs: ['API-034', 'API-002', 'API-005', 'CORE-026'],
    docs: [{ label: 'Contracts between components', file: 'docs/contracts.md' }],
    groups: [
      {
        name: 'Sending activity',
        calls: [
          call(
            'batch',
            'POST /d/batch',
            [`${core}/upload/execute-batch`, `${core}/api-client/http`],
            `${api}/device-routes/post-batch`,
            'Uploads one encrypted batch. Beside the file is a part the server can read: the times, how many events there are, a locked key for each reader, and the words for any alert. The answer holds fresh settings.',
            {
              ...aDevice,
              send: [
                [rust, "struct BatchMetadata<'a>"],
                [model, 'pub struct NotifyPayload'],
                [device, 'const batchMetadataSchema = '],
                [device, 'const notifyEntrySchema = '],
              ],
              reply: [[rust, 'struct UploadBatchResponse'], ...settings],
              specs: ['API-038', 'CORE-005'],
            },
          ),
        ],
      },
      {
        name: 'Signing in and settings',
        calls: [
          call(
            'login-material',
            'GET /user/login-material',
            `${core}/auth/login`,
            `${api}/auth/material`,
            'Asks for the salt and settings that turn this person’s password into a login key. The web app uses the same route.',
            {
              ...anyone,
              send: [shared('loginMaterialQuerySchema')],
              reply: [shared('loginMaterialSchema'), shared('hashParamsSchema')],
              specs: ['API-015'],
            },
          ),
          call(
            'register',
            'POST /d/device',
            `${core}/auth/login`,
            `${api}/device-routes/register`,
            'Signs a device in. It sends the login key, never the password, and gets back a token and its settings.',
            {
              who: 'Anyone with the login key',
              send: [
                [rust, "struct RegisterDeviceRequest<'a>"],
                [device, 'const registerDeviceSchema = '],
              ],
              reply: [[rust, 'struct RegisterDeviceResponse'], ...settings],
              specs: ['API-035', 'CORE-008'],
            },
          ),
          call(
            'settings',
            'GET /d/device',
            `${core}/api-client/http`,
            `${api}/device-routes/settings`,
            'Fetches the settings again, for example when the app starts. The important part is the list of public keys to encrypt to.',
            { ...aDevice, reply: settings, specs: ['API-036'] },
          ),
          call(
            'logout',
            'POST /d/logout',
            `${core}/auth/logout`,
            `${api}/device-routes/logout`,
            'Signs the device out. The person and their partners get an email about it.',
            { ...aDevice, specs: ['API-037', 'CORE-009'] },
          ),
        ],
      },
      {
        name: 'Other',
        calls: [
          call(
            'health',
            'GET /',
            `${core}/api-client/server-address`,
            `${api}/requests`,
            'Checks that an address the person typed really is a Virtue server.',
            { ...anyone, specs: ['API-007', 'CORE-028'] },
          ),
          call(
            'bug-report',
            'POST /bug-report',
            `${core}/requests/handle`,
            api,
            'Sends a bug report, with logs if the person agreed to include them.',
            {
              ...anyone,
              send: [[rust, "pub struct BugReportRequest<'a>"], shared('bugReportSchema')],
              specs: ['API-042'],
            },
          ),
          call(
            'hash',
            'POST /hash',
            core,
            api,
            'Only apps from before 0.1.11 send this. The API answers yes and does nothing, because those apps stop working on any other answer.',
            { ...anyone, specs: ['API-076'] },
          ),
        ],
      },
    ],
  },
  {
    id: 'web-api',
    name: 'The web app and the API',
    from: web,
    to: api,
    how: 'HTTPS, with JSON',
    body: [
      'The web app gets everything but the encrypted files from here. A signed in browser holds a cookie that scripts on the page cannot read, and the browser sends it with each request.',
      'The API only ever returns activity in its locked form. The browser opens it.',
    ],
    agree:
      'Both sides are TypeScript and import the same definitions from shared-web/types.ts. The API uses them to check what arrives, and the web app uses them as its types.',
    specs: ['API-001', 'API-003', 'API-004', 'API-075', 'WEB-004', 'WEB-071'],
    docs: [{ label: 'Accounts and keys', file: 'docs/accounts-and-keys.md' }],
    groups: [
      {
        name: 'Reading activity',
        calls: [
          call(
            'data',
            'GET /data',
            [`${web}/cache/sync`, `${web}/cache/leader`],
            `${api}/data-route/get-data`,
            'Lists the batches this person may open that are new since the last time. Each has the address of its file and a key locked for this reader. The account and the partners come along.',
            {
              ...signedIn,
              reply: [shared('dataPageSchema'), shared('batchSchema')],
              specs: ['API-033', 'WEB-013'],
            },
          ),
        ],
      },
      {
        name: 'Signing up and in',
        calls: [
          call(
            'signup-request',
            'POST /signup-request',
            `${web}/account/auth`,
            `${api}/auth/signup-request`,
            'Asks for an account. The API emails a link.',
            { ...anyone, send: [shared('signupRequestSchema')], specs: ['API-009'] },
          ),
          call(
            'signup-validate',
            'POST /signup/validate',
            `${web}/account/auth`,
            `${api}/auth`,
            'Checks the link from the email before showing the form.',
            {
              who: 'Anyone with the link',
              send: [shared('signupValidateSchema')],
              reply: [shared('signupValidationSchema')],
              specs: ['API-011'],
            },
          ),
          call(
            'signup',
            'POST /signup',
            `${web}/session/new-account`,
            `${api}/auth/signup`,
            'Creates the account. The browser sends public keys, private keys it has already locked, and a login key. It never sends the password.',
            {
              who: 'Anyone with the link',
              send: [shared('signupSchema')],
              reply: [shared('signupResponseSchema')],
              specs: ['API-010'],
            },
          ),
          call(
            'login-material',
            'GET /user/login-material',
            `${web}/session/from-login`,
            `${api}/auth/material`,
            'Asks for the salt and settings that turn the password into keys. The device uses the same route.',
            {
              ...anyone,
              send: [shared('loginMaterialQuerySchema')],
              reply: [shared('loginMaterialSchema'), shared('hashParamsSchema')],
              specs: ['API-015'],
            },
          ),
          call(
            'login',
            'POST /login',
            `${web}/session/from-login`,
            `${api}/auth/login`,
            'Signs in with the login key. The answer sets the cookie.',
            {
              who: 'Anyone with the login key',
              send: [shared('loginSchema')],
              specs: ['API-016'],
            },
          ),
          call('logout', 'POST /logout', `${web}/session`, `${api}/auth`, 'Ends the session.', {
            ...anyone,
            specs: ['API-018'],
          }),
          call(
            'reset',
            'POST /password-reset',
            `${web}/account/auth`,
            `${api}/auth`,
            'Asks for a password reset link.',
            { ...anyone, send: [shared('passwordResetRequestSchema')], specs: ['API-012'] },
          ),
          call(
            'reset-validate',
            'POST /password-reset/validate',
            `${web}/account/auth`,
            `${api}/auth`,
            'Checks the reset link before showing the form.',
            {
              who: 'Anyone with the link',
              send: [shared('passwordResetValidateSchema')],
              reply: [shared('passwordResetValidationSchema')],
              specs: ['API-013'],
            },
          ),
          call(
            'reset-finalize',
            'POST /password-reset/finalize',
            `${web}/account/auth`,
            `${api}/auth/reset`,
            'Sets a new password. This also replaces the keys, so older activity can no longer be opened.',
            {
              who: 'Anyone with the link',
              send: [shared('passwordResetSchema')],
              specs: ['API-014'],
            },
          ),
          call(
            'verify-email',
            'POST /email-verification/validate',
            web,
            `${api}/auth`,
            'Confirms an email address from the link in an email.',
            {
              who: 'Anyone with the link',
              send: [shared('verifyEmailSchema')],
              reply: [shared('emailVerifyResponseSchema')],
              specs: ['API-017'],
            },
          ),
        ],
      },
      {
        name: 'The account',
        calls: [
          call(
            'user',
            'GET /user',
            `${web}/session/restore`,
            `${api}/auth`,
            'Fetches the account, with its locked private keys.',
            { ...signedIn, reply: [shared('userSchema')], specs: ['API-019'] },
          ),
          call(
            'user-patch',
            'PATCH /user',
            `${web}/account/settings`,
            `${api}/auth`,
            'Changes the name, email address, email settings or DNS check domain.',
            {
              ...signedIn,
              send: [shared('updateUserSchema')],
              reply: [shared('updateUserResponseSchema')],
              specs: ['API-020'],
            },
          ),
          call(
            'password',
            'POST /user/password',
            `${web}/account/settings`,
            `${api}/auth/password`,
            'Changes the password. The browser locks the same private keys again with the new one, so nothing is lost.',
            { ...signedIn, send: [shared('changePasswordSchema')], specs: ['API-050'] },
          ),
          call(
            'user-delete',
            'DELETE /user',
            `${web}/account/settings`,
            `${api}/auth/delete`,
            'Deletes the account.',
            { ...signedIn, send: [shared('deleteUserSchema')], specs: ['API-021'] },
          ),
        ],
      },
      {
        name: 'Partners',
        calls: [
          call(
            'partner-list',
            'GET /partner',
            `${web}/partners/list`,
            `${api}/partners/list`,
            'Lists both directions: who can see this person, and whom this person can see.',
            { ...signedIn, reply: [shared('partnerRelationshipsSchema')], specs: ['API-026'] },
          ),
          call(
            'partner-invite',
            'POST /partner',
            `${web}/partners/list`,
            `${api}/partners/invite`,
            'Invites someone by email.',
            {
              ...signedIn,
              send: [shared('createPartnerSchema')],
              reply: [shared('createPartnerResponseSchema')],
              specs: ['API-023'],
            },
          ),
          call(
            'partner-validate',
            'POST /partner/validate',
            `${web}/partners/accept`,
            `${api}/partners`,
            'Says who sent an invite, before the partner signs in.',
            {
              who: 'Anyone with the link',
              send: [shared('inviteTokenSchema')],
              reply: [shared('partnerInviteValidationSchema')],
              specs: ['API-024'],
            },
          ),
          call(
            'partner-accept',
            'POST /partner/accept',
            `${web}/partners/accept`,
            `${api}/partners/accept`,
            'Accepts the invite. From now on, the person’s devices lock new activity for this partner too.',
            { ...signedIn, send: [shared('inviteTokenSchema')], specs: ['API-025'] },
          ),
          call(
            'partner-end',
            'DELETE /partner/:id',
            `${web}/partners/list`,
            `${api}/partners/end`,
            'Ends a partnership. Either side can.',
            { ...signedIn, specs: ['API-027'] },
          ),
        ],
      },
      {
        name: 'Devices',
        calls: [
          call(
            'device-list',
            'GET /device',
            `${web}/devices/page`,
            `${api}/device-routes/list`,
            'Lists the devices this person may see, and whether each is online.',
            { ...signedIn, reply: [shared('deviceSchema')], specs: ['API-029'] },
          ),
          call(
            'device-patch',
            'PATCH /device/:id',
            `${web}/devices/card`,
            `${api}/device-routes`,
            'Renames a device, or turns off its DNS check.',
            { ...signedIn, send: [shared('updateDeviceSchema')], specs: ['API-030'] },
          ),
          call(
            'device-delete',
            'DELETE /device/:id',
            `${web}/devices`,
            `${api}/device-routes/remove`,
            'Deletes a device and its activity.',
            { ...signedIn, specs: ['API-031'] },
          ),
        ],
      },
      {
        name: 'Locked passwords',
        calls: [
          call(
            'locked-list',
            'GET /locked-password',
            `${web}/account/passwords`,
            `${api}/locked`,
            'Lists the names of the locked passwords, without their values.',
            { ...signedIn, reply: [shared('lockedPasswordSchema')], specs: ['API-045'] },
          ),
          call(
            'locked-create',
            'POST /locked-password',
            `${web}/account/passwords`,
            `${api}/locked/store`,
            'Stores a password that the browser has already encrypted.',
            {
              ...signedIn,
              send: [shared('createLockedPasswordSchema')],
              reply: [shared('createLockedPasswordResponseSchema')],
              specs: ['API-044'],
            },
          ),
          call(
            'locked-reveal',
            'POST /locked-password/:id/reveal',
            `${web}/account/passwords`,
            `${api}/locked/reveal`,
            'Returns the encrypted value for the browser to open. Partners get an email the first time.',
            {
              ...signedIn,
              reply: [shared('revealLockedPasswordResponseSchema')],
              specs: ['API-046'],
            },
          ),
          call(
            'locked-delete',
            'DELETE /locked-password/:id',
            `${web}/account/passwords`,
            `${api}/locked`,
            'Moves one to the trash.',
            { ...signedIn, specs: ['API-047'] },
          ),
          call(
            'locked-restore',
            'POST /locked-password/:id/restore',
            `${web}/account/passwords`,
            `${api}/locked`,
            'Takes one back out of the trash.',
            { ...signedIn, specs: ['API-048'] },
          ),
          call(
            'locked-permanent',
            'DELETE /locked-password/:id/permanent',
            `${web}/account/passwords`,
            `${api}/locked`,
            'Deletes one for good.',
            { ...signedIn, specs: ['API-049'] },
          ),
        ],
      },
      {
        name: 'Bug reports and admin pages',
        calls: [
          call('bug-report', 'POST /bug-report', web, api, 'Sends a bug report from the web app.', {
            ...anyone,
            send: [shared('bugReportSchema')],
            specs: ['API-042'],
          }),
          call(
            'analytics',
            'GET /admin/analytics',
            web,
            `${api}/admin/analytics`,
            'Daily counts of accounts, devices and batches.',
            { ...admin, reply: [shared('analyticsSnapshotSchema')], specs: ['API-052'] },
          ),
          call(
            'analytics-refresh',
            'POST /admin/analytics/refresh',
            web,
            `${api}/admin/analytics`,
            'Counts them again now.',
            { ...admin, reply: [shared('analyticsSnapshotSchema')], specs: ['API-053'] },
          ),
          call(
            'query-presets',
            'GET /admin/query/presets',
            web,
            `${api}/admin/query`,
            'Lists the ready-made database questions.',
            { ...admin, reply: [shared('adminQueryPresetSchema')], specs: ['API-054'] },
          ),
          call(
            'query',
            'POST /admin/query',
            web,
            `${api}/admin/query`,
            'Runs a query that can only read.',
            {
              ...admin,
              send: [shared('adminQuerySchema')],
              reply: [shared('adminQueryResultSchema')],
              specs: ['API-055'],
            },
          ),
          call('flags', 'GET /admin/flags', web, `${api}/admin/flags`, 'Lists the feature flags.', {
            ...admin,
            reply: [shared('featureFlagSchema')],
            specs: ['API-062'],
          }),
          call(
            'flag-put',
            'PUT /admin/flags/:key',
            web,
            `${api}/admin/flags`,
            'Creates a flag or changes how many people have it.',
            { ...admin, send: [shared('upsertFeatureFlagSchema')], specs: ['API-063'] },
          ),
          call(
            'flag-delete',
            'DELETE /admin/flags/:key',
            web,
            `${api}/admin/flags`,
            'Deletes a flag.',
            { ...admin, specs: ['API-064'] },
          ),
          call(
            'flag-user',
            'PUT /admin/flags/:key/users',
            web,
            `${api}/admin/flags`,
            'Turns a flag on or off for one person.',
            { ...admin, send: [shared('setFeatureFlagOverrideSchema')], specs: ['API-065'] },
          ),
          call(
            'announcements',
            'GET /admin/announcements',
            web,
            `${api}/admin`,
            'Lists the announcements that apps show.',
            { ...admin, reply: [shared('announcementSchema')], specs: ['API-069'] },
          ),
          call(
            'announcement-post',
            'POST /admin/announcements',
            web,
            `${api}/admin`,
            'Writes an announcement.',
            { ...admin, send: [shared('createAnnouncementSchema')], specs: ['API-070'] },
          ),
          call(
            'announcement-put',
            'PUT /admin/announcements/:id',
            web,
            `${api}/admin`,
            'Edits an announcement.',
            { ...admin, send: [shared('createAnnouncementSchema')], specs: ['API-074'] },
          ),
          call(
            'announcement-delete',
            'DELETE /admin/announcements/:id',
            web,
            `${api}/admin`,
            'Deletes an announcement.',
            { ...admin, specs: ['API-071'] },
          ),
        ],
      },
    ],
  },
  {
    id: 'core-web',
    name: 'The Rust core and the web app',
    from: core,
    to: web,
    edge: ['server/r2', web],
    how: 'An encrypted file that the servers cannot open',
    body: [
      'The core and the web app never talk to each other, but this is the strictest boundary in the system. The core writes a file, the servers carry it, and the browser opens it. Nothing in between can fix a mistake, because nothing in between can read the file.',
      'The browser downloads the file straight from storage, without asking the API. The address is no secret to protect, because the file is useless without a key.',
    ],
    agree:
      'Every byte. The same formats are written twice, once in Rust and once in TypeScript. Both sides run their tests against the same example files in batch-format/vectors, so a change to only one side fails.',
    specs: ['BATCH-001', 'BATCH-007', 'BATCH-008'],
    docs: [
      { label: 'Batch format spec', file: 'batch-format/SPEC.md' },
      { label: 'Contracts between components', file: 'docs/contracts.md' },
    ],
    why: {
      text: 'Someone’s activity is private, so only the readers they chose can open it. That leaves the two ends to agree without help from the servers.',
      decision: '0001-servers-never-read-content',
    },
    groups: [
      {
        name: 'What must match',
        labels: ['The core', 'The web app'],
        calls: [
          call(
            'file',
            'The batch file',
            [`${core}/upload/build-upload`, `${core}/crypto/encrypt`],
            [`${web}/decrypt/flatten`, `${web}/decrypt/batch`],
            'The core packs the events with msgpack, a compact cousin of JSON. Then it compresses them with gzip and encrypts them with AES-256-GCM. The browser does the same in reverse.',
            {
              send: [['client/core/src/crypto.rs', 'pub fn encrypt_batch_blob']],
              reply: [['web/src/utils/api/crypto.ts', 'export async function decryptBatch(']],
              specs: ['BATCH-002'],
            },
          ),
          call(
            'event',
            'An event',
            `${core}/upload/enqueue`,
            `${web}/decrypt/flatten`,
            'Each event has a time, a type, perhaps a risk score, and data that depends on the type. The browser must accept types it does not know, because apps update at different times.',
            {
              send: [
                [model, 'pub struct LogEntry'],
                [model, 'pub enum UploadKind'],
              ],
              reply: [shared('dataLogSchema')],
              specs: ['BATCH-003', 'BATCH-004'],
            },
          ),
          call(
            'key',
            'The locked batch key',
            `${core}/crypto/wrap`,
            `${web}/decrypt/unwrap`,
            'The key of the file is locked once for each reader with their public key. The browser tells the two kinds of lock apart by their length.',
            {
              send: [['client/core/src/crypto.rs', 'pub fn wrap_batch_key_for_recipient']],
              reply: [['web/src/utils/api/crypto.ts', 'export async function unwrapBatchKey']],
              specs: ['BATCH-005'],
            },
          ),
          call(
            'password',
            'The login key',
            `${core}/crypto/password`,
            `${web}/session/derive`,
            'Both sides turn a password into the same login key. If they differed by one bit, someone who signed up on the web could not sign in on their device.',
            {
              send: [['client/core/src/crypto.rs', 'pub fn derive_password_auth']],
              reply: [
                ['web/src/utils/api/crypto.ts', 'export async function derivePasswordMaterial('],
              ],
              specs: ['API-015', 'BATCH-008'],
            },
          ),
        ],
      },
    ],
  },
  {
    id: 'api-d1',
    name: 'The API and its database',
    from: api,
    to: 'server/d1',
    how: 'SQL, inside Cloudflare',
    body: [
      'Only the API can reach this database. Nearly all the SQL is in one file, as one function for each question, so the routes do not write their own.',
      'Migrations are files that change the shape of the tables. Someone runs them before a release, while the old code is still serving, so each one has to suit both the old code and the new.',
    ],
    agree:
      'The queries and the tables. The API tests keep their own copy of the table definitions in api/test/setup.ts, so a migration has to be copied there too.',
    specs: ['API-002'],
    docs: [{ label: 'Releasing', file: 'docs/releasing.md' }],
    groups: [
      {
        name: 'The queries that matter most',
        labels: ['The function', ''],
        calls: [
          call(
            'create-batch',
            'createBatch',
            `${api}/device-routes/post-batch`,
            ['server/d1/queries/create-batch', 'server/d1/activity/batches'],
            'Adds a row for a batch: who, which device, when, and the locked keys.',
            { send: [[db, 'export async function createBatch']], specs: ['API-038'] },
          ),
          call(
            'recipients',
            'listBatchAccessRecipientsForOwner',
            `${api}/device-routes/settings`,
            ['server/d1/queries/recipients', 'server/d1/activity/partners'],
            'Finds the public key of everyone who may read this person’s activity.',
            {
              send: [[db, 'export async function listBatchAccessRecipientsForOwner']],
              specs: ['API-036'],
            },
          ),
          call(
            'visible',
            'listVisibleOwnerIds',
            `${api}/data-route/get-data`,
            'server/d1/queries/visible',
            'Finds whose activity this person may see: their own, and that of anyone who accepted them.',
            { send: [[db, 'export async function listVisibleOwnerIds']], specs: ['API-033'] },
          ),
          call(
            'list-batches',
            'listBatches',
            `${api}/data-route/get-data`,
            'server/d1/queries/list-batches',
            'Lists the batches of those people since a given time.',
            { send: [[db, 'export async function listBatches(']], specs: ['API-033'] },
          ),
        ],
      },
      {
        name: 'Who writes which tables',
        calls: [
          call(
            'accounts',
            'Accounts, sessions and links',
            `${api}/auth`,
            'server/d1/accounts',
            'Signing up, signing in and changing an account.',
          ),
          call(
            'devices',
            'Devices',
            `${api}/device-routes`,
            'server/d1/activity/devices',
            'Adding, renaming and removing devices.',
          ),
          call(
            'partners',
            'Partners',
            `${api}/partners`,
            'server/d1/activity/partners',
            'Invites, and who accepted them.',
          ),
          call(
            'locked',
            'Locked passwords',
            `${api}/locked`,
            'server/d1/accounts/locked',
            'Encrypted values and when each was opened.',
          ),
          call(
            'running',
            'Flags and announcements',
            `${api}/admin`,
            'server/d1/running',
            'Settings that admins change while the service runs.',
          ),
          call(
            'prune',
            'Daily cleanup',
            `${api}/jobs/prune`,
            'server/d1/activity/batches',
            'Deletes the rows of batches that are too old.',
          ),
        ],
      },
    ],
  },
  {
    id: 'api-r2',
    name: 'The API and file storage',
    from: api,
    to: 'server/r2',
    how: 'A storage binding, inside Cloudflare',
    body: [
      'The API writes each encrypted file once and never changes it. It does not read the files back. Browsers download them straight from storage.',
    ],
    agree:
      'The name of each file. The database does not store it. One function works it out from the version, the owner and the ID of the batch, so the API and storage can never disagree.',
    specs: ['API-038'],
    groups: [
      {
        name: 'Calls',
        labels: ['The function', ''],
        calls: [
          call(
            'name',
            'batchObject',
            [
              `${api}/device-routes/post-batch`,
              `${api}/data-route/get-data`,
              `${api}/device-routes/remove`,
            ],
            'server/r2/names/batch-object',
            'Works out the name and the download address of a batch.',
            { send: [['api/src/lib/batch-url.ts', 'export function batchObject']] },
          ),
          call(
            'put',
            'putObject',
            `${api}/device-routes/post-batch`,
            'server/r2/objects/put',
            'Stores the file, before the row is added to the database.',
            { send: [['api/src/lib/r2.ts', 'export async function putObject(']] },
          ),
          call(
            'delete',
            'deleteObject',
            [`${api}/device-routes/remove`, `${api}/device-routes/post-batch`],
            'server/r2/objects/delete',
            'Deletes the files of a device that someone deletes. Old files go on their own, by a rule in storage.',
            { send: [['api/src/lib/r2.ts', 'export async function deleteObject(']] },
          ),
        ],
      },
    ],
  },
  {
    id: 'api-email',
    name: 'The API and email',
    from: api,
    to: 'server/email',
    how: 'Amazon SES to send, and a webhook for what comes back',
    body: [
      'Everything that has to reach a person outside the web app goes by email. Amazon delivers it.',
      'Amazon also calls the API, to say that an address does not work or that someone marked an email as spam. A call in that direction is named a webhook.',
    ],
    agree:
      'Amazon decides the shape of its messages. Anyone could send one to this address, so the API checks the signature on each.',
    specs: ['API-056', 'API-067'],
    groups: [
      {
        name: 'Sending',
        calls: [
          call(
            'send',
            'sendEmail',
            [
              `${api}/alerts/notify`,
              `${api}/alerts/device-emails`,
              `${api}/auth/signup-request`,
              `${api}/partners/invite`,
              `${api}/partners/accept`,
              `${api}/jobs/digests`,
            ],
            'server/email/send/send-email',
            'The one way out for every email: links, invites, alerts and summaries.',
            { specs: ['API-067'] },
          ),
        ],
      },
      {
        name: 'Coming back',
        calls: [
          call(
            'sns',
            'POST /email/sns',
            'server/email',
            'server/email/bounces/webhook',
            'Amazon reports a bounce or a complaint. The API then stops writing to that address.',
            {
              who: 'Amazon, checked by signature',
              send: [['api/src/lib/sns.ts', 'export const snsMessageSchema = ']],
              specs: ['API-041'],
            },
          ),
        ],
      },
    ],
  },
  {
    id: 'api-donate',
    name: 'The API and the newsletter list',
    from: api,
    to: 'server/donate',
    how: 'SQL, straight into the database of the donations Worker',
    body: [
      'The newsletter list lives with donations, away from the accounts. The API writes to that database directly. There is no request between the two Workers, so this boundary is easy to miss: the API depends on a table that another part owns.',
    ],
    agree:
      'One table, newsletter_signups. Its migrations are in api-donate, but the code that uses it is in the API. Change them together.',
    specs: ['DONATE-018', 'API-058'],
    groups: [
      {
        name: 'Queries',
        labels: ['The function', ''],
        calls: [
          call(
            'claim',
            'claimNewsletterConfirmation',
            api,
            [`${newsletter}/claim`, 'server/donate/tables/signups'],
            'Saves an address that has not been confirmed yet.',
            {
              send: [
                ['api/src/lib/newsletter.ts', 'export async function claimNewsletterConfirmation('],
              ],
              specs: ['API-058'],
            },
          ),
          call(
            'confirm',
            'confirmNewsletterSignup',
            api,
            [`${newsletter}/confirm`, 'server/donate/tables/signups'],
            'Marks the address as confirmed.',
            { specs: ['API-059'] },
          ),
          call(
            'unsubscribe',
            'unsubscribeNewsletterToken',
            api,
            [`${newsletter}/unsubscribe`, 'server/donate/tables/signups'],
            'Takes the address off the list.',
            { specs: ['API-060'] },
          ),
        ],
      },
    ],
  },
  {
    id: 'landing-api',
    name: 'The website and the API',
    from: 'server/landing',
    to: api,
    how: 'HTML forms over HTTPS',
    body: [
      'The website is plain files with no server of its own. Its newsletter forms post straight to the API, which answers by sending the browser back to a page on the website. They work without JavaScript.',
    ],
    agree:
      'The names of the form fields, and the addresses of the pages that the API sends people back to.',
    specs: ['API-058', 'API-059', 'API-060', 'API-042'],
    groups: [
      {
        name: 'Newsletter',
        calls: [
          call(
            'newsletter',
            'POST /newsletter',
            'server/landing/pages/newsletter',
            `${newsletter}/claim`,
            'Asks to join the newsletter. An email with a link to confirm follows.',
            { ...anyone, specs: ['API-058'] },
          ),
          call(
            'newsletter-confirm',
            'POST /newsletter/confirm',
            'server/landing/pages',
            `${newsletter}/confirm`,
            'Confirms the address. It takes a click on a button, because mail scanners open links on their own.',
            { who: 'Anyone with the link', specs: ['API-059'] },
          ),
          call(
            'newsletter-unsubscribe-page',
            'GET /newsletter/unsubscribe',
            'server/landing/pages',
            newsletter,
            'Sends a reader who opened the unsubscribe link to the page with the button.',
            { who: 'Anyone with the link', specs: ['API-060'] },
          ),
          call(
            'newsletter-unsubscribe',
            'POST /newsletter/unsubscribe',
            'server/landing/pages',
            `${newsletter}/unsubscribe`,
            'Leaves the newsletter. Mail programs call this too, for their own unsubscribe button.',
            { who: 'Anyone with the link', specs: ['API-060'] },
          ),
        ],
      },
      {
        name: 'Bug reports',
        calls: [
          call(
            'bug-report',
            'POST /bug-report',
            'server/landing',
            api,
            'Sends a bug report from the website.',
            { ...anyone, send: [shared('bugReportSchema')], specs: ['API-042'] },
          ),
        ],
      },
    ],
  },
  {
    id: 'landing-donate',
    name: 'The website and donations',
    from: 'server/landing',
    to: 'server/donate',
    how: 'HTTPS, with JSON',
    body: [
      'The donation page asks for the goals to show, and starts a payment. The donor then pays on a page that Stripe runs, so card details never pass through our code.',
      'Stripe calls back when a payment is done. The donation is recorded then, and not when the donor returns to the website, because they might close the page.',
    ],
    agree:
      'The two sides write the shapes out separately, in TypeScript. Stripe decides the shape of its own calls and signs them.',
    specs: ['DONATE-001', 'DONATE-003', 'DONATE-004'],
    groups: [
      {
        name: 'From the website',
        calls: [
          call(
            'checkout',
            'POST /checkout',
            'server/landing/pages/donate-form',
            'server/donate/payments/checkout',
            'Sends an amount and whether it repeats. The answer is the address of the Stripe page.',
            {
              ...anyone,
              send: [['api-donate/src/routes/checkout.ts', 'const checkoutSchema = ']],
              specs: ['DONATE-006'],
            },
          ),
          call(
            'goals',
            'GET /goals',
            'server/landing/pages',
            'server/donate/goals/get-goals',
            'Fetches the goals and how far along each one is.',
            { ...anyone, specs: ['DONATE-010'] },
          ),
        ],
      },
      {
        name: 'From Stripe',
        calls: [
          call(
            'webhook',
            'POST /webhook',
            'server/donate/payments/checkout',
            'server/donate/payments/webhook',
            'Reports a finished payment, or a monthly donation that ended.',
            { who: 'Stripe, checked by signature', specs: ['DONATE-011', 'DONATE-012'] },
          ),
        ],
      },
    ],
  },
];

/** Routes the servers have that no part of the map calls. check-arch.ts knows them from here. */
export const LEFT_OUT: Record<string, string> = {
  'POST /app-store/notifications': 'Apple calls it when a parent takes back consent.',
  'GET /dev/emails': 'Shows the email templates to developers.',
  'GET /r2/*': 'Serves files on a developer’s computer.',
  'api-donate GET /': 'Says that the donations Worker is running.',
};

export const allCalls = (boundary: Boundary) => boundary.groups.flatMap((g) => g.calls);

export const findBoundary = (id?: string) => BOUNDARIES.find((b) => b.id === id);

/** The boundary that an arrow between two parts opens. */
export const boundaryFor = (from: string, to: string) =>
  BOUNDARIES.find((b) =>
    b.edge ? b.edge[0] === from && b.edge[1] === to : b.from === from && b.to === to,
  );

/** The boundary between two parts, whichever way round they are given. */
export const boundaryBetween = (a: string, b: string) =>
  BOUNDARIES.find((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a)) ??
  boundaryFor(a, b) ??
  boundaryFor(b, a);

export type Crossing = {
  boundary: Boundary;
  call: Call;
  /** Whether the call leaves the box or arrives at it. */
  way: 'out' | 'in';
  /** The boxes at the other end. */
  others: string[];
};

const under = (path: string, box: string) => path === box || path.startsWith(`${box}/`);

/** Every call with an end at a box or inside it, and the other end outside its part. */
export function crossingsAt(path: string): Crossing[] {
  const part = path.split('/').slice(0, 2).join('/');
  return BOUNDARIES.flatMap((boundary) =>
    allCalls(boundary).flatMap((call): Crossing[] => {
      const outside = (paths: string[]) => paths.filter((p) => !under(p, part));
      const out = call.from.some((p) => under(p, path)) ? outside(call.to) : [];
      const into = call.to.some((p) => under(p, path)) ? outside(call.from) : [];
      return [
        ...(out.length ? [{ boundary, call, way: 'out' as const, others: out }] : []),
        ...(into.length ? [{ boundary, call, way: 'in' as const, others: into }] : []),
      ];
    }),
  );
}
