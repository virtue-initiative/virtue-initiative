// Every kind of data the system handles, and where each one goes. scripts/check-arch.ts fails
// when a database table is in no row, or when a call named here does not exist.

/** The places data can be, left to right. */
export const PLACES = [
  'Their device',
  'Virtue’s servers',
  'A browser',
  'Email and others',
] as const;
export type Place = 0 | 1 | 2 | 3;

/** `open`: whoever is at that place can read it. `locked`: they hold it but cannot. */
export type Cell = { text: string; state: 'open' | 'locked' };

export type Datum = {
  id: string;
  name: string;
  what: string;
  cells: Partial<Record<Place, Cell>>;
  moves: [from: Place, to: Place][];
  /** How long it is kept, and where. */
  until: string;
  /** Tables that hold it, as `api.users` or `api-donate.goals`. */
  tables?: string[];
  /** The calls that carry it, as boundary and call. */
  calls?: [boundary: string, call: string][];
  /** The story that follows it step by step. */
  flow?: string;
};

const open = (text: string): Cell => ({ text, state: 'open' });
const locked = (text: string): Cell => ({ text, state: 'locked' });

export const DATA: { name: string; rows: Datum[] }[] = [
  {
    name: 'Activity',
    rows: [
      {
        id: 'screenshots',
        name: 'Screenshots',
        what: 'The device takes them at random times, blacks out the text, shrinks and blurs them, and locks them before they leave.',
        cells: {
          0: open('Taken, blacked out, blurred'),
          1: locked('A file it cannot open'),
          2: open('A small, blurry picture'),
        },
        moves: [
          [0, 1],
          [1, 2],
        ],
        until:
          'The servers and the browser keep them for 30 days. The device drops them after the upload.',
        tables: ['api.batches'],
        calls: [
          ['core-api', 'batch'],
          ['api-r2', 'put'],
          ['core-web', 'file'],
        ],
        flow: 'screenshot',
      },
      {
        id: 'events',
        name: 'Other events',
        what: 'Such as stopping Virtue, a missed screenshot, or signing in to the computer. They travel in the same locked file as the screenshots.',
        cells: {
          0: open('What happened, and when'),
          1: locked('In the same file'),
          2: open('Lines in the log'),
        },
        moves: [
          [0, 1],
          [1, 2],
        ],
        until: 'The servers and the browser keep them for 30 days.',
        tables: ['api.batches'],
        calls: [
          ['core-api', 'batch'],
          ['core-web', 'event'],
        ],
      },
      {
        id: 'file-keys',
        name: 'The keys to those files',
        what: 'Each file has its own key. The device locks one copy of it for each reader.',
        cells: {
          0: open('A new key for each file'),
          1: locked('One copy for each reader'),
          2: open('Unlocked, to open the file'),
        },
        moves: [
          [0, 1],
          [1, 2],
        ],
        until: '30 days, in the same row as the times and counts.',
        tables: ['api.batches'],
        calls: [
          ['core-api', 'batch'],
          ['web-api', 'data'],
          ['core-web', 'key'],
        ],
        flow: 'screenshot',
      },
      {
        id: 'labels',
        name: 'Times and counts',
        what: 'The label on each file. This is what Virtue can see about someone’s activity.',
        cells: {
          0: open('Counted by the device'),
          1: open('Which device, when, and how many risky events'),
          2: open('Used to sort the log'),
        },
        moves: [
          [0, 1],
          [1, 2],
        ],
        until: '30 days.',
        tables: ['api.batches'],
        calls: [
          ['core-api', 'batch'],
          ['web-api', 'data'],
        ],
        flow: 'screenshot',
      },
      {
        id: 'alerts',
        name: 'Alerts',
        what: 'A short, open note beside the locked file, sent only for something urgent. The server needs it to write the email.',
        cells: {
          0: open('What was urgent'),
          1: open('Read to write the email, not saved with the file'),
          3: open('An email to each partner'),
        },
        moves: [
          [0, 1],
          [1, 3],
        ],
        until: 'The email stays in the partner’s inbox.',
        calls: [
          ['core-api', 'batch'],
          ['api-email', 'send'],
        ],
        flow: 'alert',
      },
    ],
  },
  {
    name: 'Accounts and keys',
    rows: [
      {
        id: 'password',
        name: 'Password',
        what: 'It is turned into a login key wherever someone types it. Only the login key is sent.',
        cells: {
          0: open('Typed to sign in, not kept'),
          1: locked('A hash of the login key'),
          2: open('Typed, then made into two keys'),
        },
        moves: [
          [0, 1],
          [2, 1],
        ],
        until: 'The hash stays until the account is deleted.',
        tables: ['api.users'],
        calls: [
          ['web-api', 'signup'],
          ['web-api', 'login'],
          ['core-api', 'register'],
        ],
        flow: 'password',
      },
      {
        id: 'private-keys',
        name: 'Private keys',
        what: 'These open activity. The browser makes them, and locks them with a key made from the password before it stores them on the server.',
        cells: {
          1: locked('Kept safe, still locked'),
          2: open('Made here, and unlocked here'),
        },
        moves: [
          [2, 1],
          [1, 2],
        ],
        until: 'Until the account is deleted. A password reset replaces them.',
        tables: ['api.users'],
        calls: [
          ['web-api', 'signup'],
          ['web-api', 'user'],
        ],
        flow: 'password',
      },
      {
        id: 'public-keys',
        name: 'Public keys',
        what: 'These lock things for one reader. They are safe to share, and a device needs one for everyone who may read its activity.',
        cells: {
          0: open('Used to lock each file’s key'),
          1: open('Handed to the right devices'),
          2: open('Made here'),
        },
        moves: [
          [2, 1],
          [1, 0],
        ],
        until: 'Until the account is deleted. A password reset replaces them.',
        tables: ['api.users'],
        calls: [
          ['web-api', 'signup'],
          ['core-api', 'settings'],
        ],
        flow: 'partner',
      },
      {
        id: 'profile',
        name: 'Email address, name and settings',
        what: 'What someone tells Virtue about themselves, such as how often they want a summary. The device needs only the domain for the DNS check.',
        cells: {
          0: open('The DNS check domain'),
          1: open('The whole profile'),
          2: open('Entered and changed here'),
        },
        moves: [
          [2, 1],
          [1, 2],
          [1, 0],
        ],
        until: 'Until the account is deleted.',
        tables: ['api.users'],
        calls: [
          ['web-api', 'user'],
          ['web-api', 'user-patch'],
          ['core-api', 'settings'],
        ],
      },
      {
        id: 'sessions',
        name: 'Sign-in sessions',
        what: 'A long random token that says who is asking. The server keeps only a hash, so a copy of the database cannot be used to sign in.',
        cells: {
          0: open('A token of its own'),
          1: locked('A hash of each token'),
          2: open('A cookie'),
        },
        moves: [
          [1, 0],
          [1, 2],
        ],
        until:
          'A browser session lasts a year at most. A device stays signed in until it signs out.',
        tables: ['api.user_sessions', 'api.device_sessions'],
        calls: [
          ['web-api', 'login'],
          ['core-api', 'register'],
        ],
      },
      {
        id: 'links',
        name: 'Links in emails',
        what: 'They confirm an address, reset a password or accept an invite. Each holds a random token that works once.',
        cells: { 1: locked('A hash of the token'), 3: open('The link itself') },
        moves: [[1, 3]],
        until: 'Until the link expires.',
        tables: ['api.email_tokens'],
        calls: [
          ['web-api', 'signup-request'],
          ['web-api', 'reset'],
          ['api-email', 'send'],
        ],
      },
      {
        id: 'locked-passwords',
        name: 'Locked passwords',
        what: 'A password that someone hides from themselves, such as for a filter. The browser locks it. Opening it emails the partners.',
        cells: {
          1: locked('The value, but not its label'),
          2: open('Locked here, and opened here'),
          3: open('An email the first time it is opened'),
        },
        moves: [
          [2, 1],
          [1, 2],
          [1, 3],
        ],
        until: 'Until it is deleted, and 7 days in the trash.',
        tables: ['api.locked_passwords'],
        calls: [
          ['web-api', 'locked-create'],
          ['web-api', 'locked-reveal'],
        ],
      },
    ],
  },
  {
    name: 'Devices and partners',
    rows: [
      {
        id: 'devices',
        name: 'Device details',
        what: 'The name, the platform and the version of the app. From an iPhone, also an ID for the App Store download.',
        cells: {
          0: open('Sent when it signs in'),
          1: open('One row for each device'),
          2: open('The list of devices'),
        },
        moves: [
          [0, 1],
          [1, 2],
        ],
        until: 'Until the device is deleted. Signing out only marks it.',
        tables: ['api.devices'],
        calls: [
          ['core-api', 'register'],
          ['web-api', 'device-list'],
        ],
      },
      {
        id: 'partners',
        name: 'Partnerships',
        what: 'Who may read whose activity. An invite counts only once the partner accepts it.',
        cells: {
          1: open('Who may read whom'),
          2: open('Invited and accepted here'),
          3: open('The invite, and the answer'),
        },
        moves: [
          [2, 1],
          [1, 2],
          [1, 3],
        ],
        until: 'Until either person ends it.',
        tables: ['api.partners'],
        calls: [
          ['web-api', 'partner-invite'],
          ['web-api', 'partner-accept'],
          ['web-api', 'partner-list'],
        ],
        flow: 'partner',
      },
      {
        id: 'summaries',
        name: 'Summaries',
        what: 'A daily or weekly email that says how many risky events there were. It is worked out from the counts, so it holds no pictures.',
        cells: { 1: open('Added up from the counts'), 3: open('An email to each partner') },
        moves: [[1, 3]],
        until: 'Nothing new is stored.',
        tables: ['api.batches'],
        calls: [['api-email', 'send']],
      },
      {
        id: 'device-file',
        name: 'What the device remembers',
        what: 'Its token, its settings and the events that are waiting to go out, in one encrypted file.',
        cells: { 0: open('One encrypted file') },
        moves: [],
        until: 'Until the person signs out.',
      },
    ],
  },
  {
    name: 'Running the service',
    rows: [
      {
        id: 'flags',
        name: 'Announcements and feature flags',
        what: 'Admins write them. Apps show the announcement, and turn features on or off.',
        cells: {
          0: open('Shown, or switched on'),
          1: open('Who gets which'),
          2: open('Written by an admin'),
        },
        moves: [
          [2, 1],
          [1, 0],
        ],
        until: 'Until an admin deletes them.',
        tables: ['api.announcements', 'api.feature_flags'],
        calls: [
          ['web-api', 'announcement-post'],
          ['web-api', 'flag-put'],
          ['core-api', 'settings'],
        ],
      },
      {
        id: 'counts',
        name: 'Daily numbers',
        what: 'How many accounts, devices and files there are. They name nobody. The list of who is an admin is kept here too.',
        cells: { 1: open('Totals for each day'), 2: open('The admin page') },
        moves: [[1, 2]],
        until: 'Kept.',
        tables: ['api.analytics_snapshots', 'api.admins'],
        calls: [['web-api', 'analytics']],
      },
      {
        id: 'bugs',
        name: 'Bug reports',
        what: 'What went wrong, and the logs if the person includes them. The app takes sign-in tokens out of the logs first.',
        cells: {
          0: open('Written in the app'),
          1: open('Passed on, not kept'),
          2: open('Written on the web'),
          3: open('An email to the team'),
        },
        moves: [
          [0, 1],
          [2, 1],
          [1, 3],
        ],
        until: 'The email stays in the team’s inbox.',
        calls: [
          ['core-api', 'bug-report'],
          ['web-api', 'bug-report'],
          ['landing-api', 'bug-report'],
        ],
      },
      {
        id: 'bounces',
        name: 'Failed email addresses',
        what: 'Amazon says when an email could not be delivered or was marked as spam. Virtue then stops writing to that address.',
        cells: { 1: open('The address and the reason'), 3: open('Reported by Amazon') },
        moves: [[3, 1]],
        until: 'Until someone proves that the address works, by opening a link sent to it.',
        tables: ['api.email_bounces'],
        calls: [['api-email', 'sns']],
      },
      {
        id: 'spam',
        name: 'Spam checks',
        what: 'Cloudflare checks that a person filled in a form, using the answer from the browser and its IP address.',
        cells: {
          1: open('Passed on, not kept'),
          2: open('An answer that proves a person'),
          3: open('Checked by Cloudflare'),
        },
        moves: [
          [2, 1],
          [1, 3],
        ],
        until: 'Not kept by Virtue.',
        calls: [
          ['web-api', 'signup-request'],
          ['landing-api', 'newsletter'],
        ],
      },
      {
        id: 'consent',
        name: 'Notices from Apple',
        what: 'Apple says when a parent takes back consent for a child. The API signs that device out.',
        cells: { 1: open('Checked, then the device is signed out'), 3: open('Sent by Apple') },
        moves: [[3, 1]],
        until: 'The notice is not kept.',
      },
    ],
  },
  {
    name: 'Newsletter and donations',
    rows: [
      {
        id: 'newsletter',
        name: 'Newsletter addresses',
        what: 'The address, with the country and region it came from. They are kept apart from the accounts.',
        cells: {
          1: open('Address, country and region'),
          2: open('Entered on the website'),
          3: open('A link to confirm'),
        },
        moves: [
          [2, 1],
          [1, 3],
        ],
        until: 'Kept, and marked when someone unsubscribes.',
        tables: ['api-donate.newsletter_signups'],
        calls: [
          ['landing-api', 'newsletter'],
          ['api-donate', 'claim'],
        ],
      },
      {
        id: 'donations',
        name: 'Donations',
        what: 'The donor pays on a page that Stripe runs. Card details go to Stripe and never to Virtue.',
        cells: {
          1: open('Name, email, phone and amount'),
          2: open('An amount, then a payment'),
          3: open('Card details, at Stripe'),
        },
        moves: [
          [2, 1],
          [2, 3],
          [3, 1],
        ],
        until: 'Kept as a record.',
        tables: ['api-donate.donations', 'api-donate.stripe_events'],
        calls: [
          ['landing-donate', 'checkout'],
          ['landing-donate', 'webhook'],
        ],
      },
      {
        id: 'goals',
        name: 'Donation goals',
        what: 'What the donations are working towards. Someone updates the numbers by hand.',
        cells: { 1: open('Goals and amounts'), 2: open('Shown on the website') },
        moves: [[1, 2]],
        until: 'Kept.',
        tables: ['api-donate.goals'],
        calls: [['landing-donate', 'goals']],
      },
    ],
  },
];
