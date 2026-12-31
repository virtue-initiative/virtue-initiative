// Where data goes: each flow follows one thing, and says what it looks like at each stop. The
// examples are made up, but their shapes are the real ones. scripts/check-arch.ts checks that
// every place, boundary and call named here exists.
import vectors from '../../../batch-format/vectors/batch.json';

/** The three places data can be, left to right. */
export const LANES = ['Their device', 'Virtue’s servers', 'A browser'] as const;
export type Lane = 0 | 1 | 2;

export type Look =
  | { image: string; alt: string; width: number; height: number }
  /** One line for each entry. */
  | { text: string[] };

export type Stop = {
  lane: Lane;
  /** The part of the system that has it now. */
  place: string;
  /** What happens to the data on the way here. A verb first. */
  action: string;
  /** What the data is now. */
  now: string;
  text: string;
  look?: Look;
  /** Who can make sense of the data in this form. */
  reads: string;
  /** True when the server holds it but cannot open it. */
  locked?: boolean;
  /** The box on the map whose code does this. */
  code: string;
  /** How it crossed from the lane before: a boundary, and the call in it. */
  over?: { boundary: string; call: string; name: string };
};

export type Flow = {
  id: string;
  name: string;
  question: string;
  intro: string;
  stops: Stop[];
  /** What is left afterwards. */
  left: { place: string; keeps: string; until: string }[];
};

/** The start of a real encrypted batch, from the examples that both sides test against. */
const scrambled = vectors.cases[0].blob_hex
  .slice(0, 96)
  .match(/.{24}/g)!
  .map((line) => line.match(/../g)!.join(' '));

const screenshot: Flow = {
  id: 'screenshot',
  name: 'A screenshot',
  question: 'How does a partner see a picture that Virtue cannot?',
  intro:
    'This is the main thing Virtue moves. Follow one picture of a recipe page from the screen to a partner. Watch it shrink, get locked, and split in two.',
  stops: [
    {
      lane: 0,
      place: 'Client app',
      action: 'Take a picture of the screen',
      now: 'A full picture',
      text: 'The app takes it at a random time. This version exists only in memory and never leaves the device.',
      look: {
        image: '/flow/screen.webp',
        alt: 'A made-up recipe page for tomato soup, with readable text.',
        width: 960,
        height: 540,
      },
      reads: 'This device',
      code: 'device/core/screenshot/capture',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Rate it, then black out the text',
      now: 'The same picture, without words',
      text: 'A small model on the device rates how likely the picture is to be explicit. Then the core covers the words it can find.',
      look: {
        image: '/flow/redacted.webp',
        alt: 'The same page with a black box over every word.',
        width: 960,
        height: 540,
      },
      reads: 'This device',
      code: 'device/core/screenshot/redact',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Shrink it and blur it',
      now: 'A tiny, blurry picture',
      text: 'A 1920 by 1080 screen becomes 240 by 135. This is all that anyone else will ever see. The big picture is thrown away.',
      look: {
        image: '/flow/sent.webp',
        alt: 'A very small, blurred version in which only colors and large shapes are left.',
        width: 240,
        height: 135,
      },
      reads: 'This device',
      code: 'device/core/screenshot/shrink',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Add the time and the rating',
      now: 'An event, waiting in line',
      text: 'The picture becomes one event in a list. The list goes out about once an hour, or sooner if something in it is urgent.',
      look: {
        text: [
          'ts:    1700000000000',
          'type:  "screenshot"',
          'risk:  0.02',
          'data:  { image: <picture>, … }',
        ],
      },
      reads: 'This device',
      code: 'device/core/upload/enqueue',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Pack the list and lock it',
      now: 'A locked file, and one key for each reader',
      text: 'The core makes a new key and encrypts the whole list with it. Then it locks a copy of that key for each reader, using their public key. Only their private key can open it.',
      look: {
        text: [
          'file:',
          ...scrambled.map((line) => `  ${line}`),
          'keys:',
          '  you:      <key, locked for you>',
          '  partner:  <key, locked for them>',
        ],
      },
      reads: 'You and your partners',
      locked: true,
      code: 'device/core/upload/build-upload',
    },
    {
      lane: 1,
      place: 'API',
      action: 'Upload it',
      now: 'The locked file, with a label',
      text: 'The label is the part Virtue can read: which device, when, and how many events there are of each kind. The file itself stays shut.',
      look: {
        text: [
          'start_time:    1699996400000',
          'end_time:      1700000000000',
          'event_counts:  { total: 12, high: 0,',
          '                 medium: 0, screenshot: 9 }',
          'access_keys:   { you: …, partner: … }',
          'file:          <locked>',
        ],
      },
      reads: 'Virtue reads the label only',
      locked: true,
      code: 'server/api/device-routes/post-batch',
      over: { boundary: 'core-api', call: 'batch', name: 'POST /d/batch' },
    },
    {
      lane: 1,
      place: 'File storage and database',
      action: 'Split it in two',
      now: 'A file here, a row there',
      text: 'The locked file goes to file storage. The times, some of the counts and the locked keys go into a row of the database. The ID of the batch ties them together.',
      look: {
        text: [
          'storage:',
          '  user/<you>/batches/<id>.enc',
          'database row:',
          '  id, user_id, device_id,',
          '  start_time, end_time, access_keys,',
          '  high_risk_count, medium_risk_count',
        ],
      },
      reads: 'Virtue reads the row, but not the file',
      locked: true,
      code: 'server/r2/objects/put',
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Ask what is new',
      now: 'A list of files to fetch',
      text: 'The browser of a partner asks for new batches. Each one comes with the address of its file and the one locked key that is meant for this reader.',
      look: {
        text: [
          'batches: [{',
          '  start_time, end_time, device_id,',
          '  url:            ".../<id>.enc"',
          '  encrypted_key:  <key, locked for them>',
          '}]',
        ],
      },
      reads: 'The partner',
      locked: true,
      code: 'partner/web/cache/sync',
      over: { boundary: 'web-api', call: 'data', name: 'GET /data' },
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Download the file, and unlock the key, then the file',
      now: 'The list of events again',
      text: 'The browser opens the key with the private key of the partner, and the file with that key. This is the first time since the device that anyone can read it.',
      look: {
        text: [
          'ts:    1700000000000',
          'type:  "screenshot"',
          'risk:  0.02',
          'data:  { image: <picture>, … }',
        ],
      },
      reads: 'The partner',
      code: 'partner/web/decrypt/flatten',
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Show it',
      now: 'The blurry picture, on their screen',
      text: 'The partner sees what left the device: a small, blurred picture with its time and rating. You see the same in your own browser.',
      look: {
        image: '/flow/sent.webp',
        alt: 'The same small, blurred picture that left the device.',
        width: 240,
        height: 135,
      },
      reads: 'The partner',
      code: 'partner/web/logs/gallery',
    },
  ],
  left: [
    {
      place: 'Their device',
      keeps: 'Nothing, once the upload has worked.',
      until: 'If an upload fails, the events wait and go out later.',
    },
    {
      place: 'Virtue’s servers',
      keeps: 'The locked file, and the row that describes it.',
      until: '30 days.',
    },
    {
      place: 'A browser',
      keeps: 'An opened copy, so the page loads fast the next time.',
      until: '30 days, or until the reader signs out.',
    },
  ],
};

const password: Flow = {
  id: 'password',
  name: 'A password',
  question: 'How can Virtue check a password without being able to use it?',
  intro:
    'Signing up turns one password into two keys that go different ways. One proves who you are. The other never leaves the browser, and it is why nobody at Virtue can open your activity.',
  stops: [
    {
      lane: 2,
      place: 'Web app',
      action: 'Type a password',
      now: 'The password',
      text: 'It stays in this browser. No server ever receives it.',
      look: { text: ['correct horse battery staple'] },
      reads: 'This browser',
      code: 'partner/web/account/auth',
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Mix it with random salt, slowly, and split it',
      now: 'Two keys',
      text: 'The mixing is slow on purpose, which makes guessing passwords slow too. The two keys come from the same password, but neither one reveals the other.',
      look: {
        text: ['login key:     <proves who you are>', 'wrapping key:  <locks your private keys>'],
      },
      reads: 'This browser',
      code: 'partner/web/session/derive',
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Make key pairs, and lock the private halves',
      now: 'Public keys, and locked private keys',
      text: 'Anyone may use a public key to lock something for you. Only the private key opens it, so the browser locks the private keys with the wrapping key before they go anywhere.',
      look: {
        text: ['public keys:   <open to anyone>', 'private keys:  <locked>'],
      },
      reads: 'This browser',
      code: 'partner/web/session/new-account',
    },
    {
      lane: 1,
      place: 'API',
      action: 'Send everything but the password and the wrapping key',
      now: 'What Virtue is given',
      text: 'The server gets enough to check who you are, and to hand your locked keys back to you. It does not get enough to open them.',
      look: {
        text: [
          'password_auth:       <login key>',
          'password_salt:       <random>',
          'pub_key:             <open>',
          'encrypted_priv_key:  <locked>',
          '(and a second pair, for X-Wing)',
        ],
      },
      reads: 'Virtue, except the private keys',
      locked: true,
      code: 'server/api/auth/signup',
      over: { boundary: 'web-api', call: 'signup', name: 'POST /signup' },
    },
    {
      lane: 1,
      place: 'Database',
      action: 'Scramble the login key once more',
      now: 'One row for your account',
      text: 'The database holds a hash of the login key. A hash can be checked but not turned back, so someone who copied the database could not sign in with it.',
      look: {
        text: [
          'email:          you@example.com',
          'password_hash:  <hash of login key>',
          'pub_key:        <open>',
          'priv_key:       <locked>',
        ],
      },
      reads: 'Virtue, except the private keys',
      locked: true,
      code: 'server/d1/accounts/users',
    },
    {
      lane: 2,
      place: 'Web app, another day',
      action: 'Sign in, and fetch the locked keys back',
      now: 'Your private keys, still locked',
      text: 'Another browser asks for the salt, makes the same two keys from your password, and proves itself with the login key. Then it fetches your account.',
      look: { text: ['encrypted_priv_key:  <locked>'] },
      reads: 'This browser, after the next step',
      locked: true,
      code: 'partner/web/session/from-login',
      over: { boundary: 'web-api', call: 'user', name: 'GET /user' },
    },
    {
      lane: 2,
      place: 'Web app',
      action: 'Open them with the wrapping key',
      now: 'Your private keys, ready to use',
      text: 'Now the browser can open activity that was locked for you. If you forget the password, nobody can make the wrapping key again. A reset therefore gives you new keys, and you cannot open your older activity.',
      reads: 'This browser',
      code: 'partner/web/session/from-login',
    },
  ],
  left: [
    {
      place: 'Their device',
      keeps: 'A token of its own from signing in. It gets public keys only.',
      until: 'Until it signs out.',
    },
    {
      place: 'Virtue’s servers',
      keeps: 'A hash of the login key, the salt, the public keys and the locked private keys.',
      until: 'Until the account is deleted.',
    },
    {
      place: 'A browser',
      keeps: 'The wrapping key, so that a reload does not ask for the password.',
      until: 'Until you sign out.',
    },
  ],
};

const partner: Flow = {
  id: 'partner',
  name: 'A new partner’s key',
  question: 'How does a device learn who may read its activity?',
  intro:
    'Adding a partner moves only one thing: their public key. It travels from their browser, through the servers, to your device. Nothing you recorded earlier is sent again.',
  stops: [
    {
      lane: 2,
      place: 'The partner’s browser',
      action: 'Make a key pair at sign-up',
      now: 'A public key and a private key',
      text: 'The partner made these when they created their own account. The private key goes to the server only in locked form.',
      look: { text: ['public key:   <open to anyone>', 'private key:  <locked>'] },
      reads: 'The partner',
      code: 'partner/web/session/new-account',
    },
    {
      lane: 1,
      place: 'Database',
      action: 'Accept your invite',
      now: 'A link between two accounts',
      text: 'You sent the invite by email. Accepting it marks the partnership as accepted, and that is the whole change. The public key of the partner was already here.',
      look: {
        text: [
          'watching_user_id:  you',
          'watcher_user_id:   partner',
          'status:            "accepted"',
        ],
      },
      reads: 'Virtue',
      code: 'server/api/partners/accept',
      over: { boundary: 'web-api', call: 'partner-accept', name: 'POST /partner/accept' },
    },
    {
      lane: 1,
      place: 'API',
      action: 'Collect the keys of everyone who may read',
      now: 'New settings for your device',
      text: 'The servers never call a device. The API waits until your device uploads something, and puts the new list in its answer.',
      look: {
        text: [
          'wrapping_keys: [',
          '  { user_id: you,      pub_key: … },',
          '  { user_id: partner,  pub_key: … }',
          ']',
        ],
      },
      reads: 'Virtue and your device',
      code: 'server/api/device-routes/settings',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Come back with the answer to an upload',
      now: 'A longer list of readers',
      text: 'The core saves the settings. The upload that fetched them was locked for the old list, so the new partner cannot open that one.',
      look: { text: ['readers:  you, partner'] },
      reads: 'This device',
      code: 'device/core/upload/commit-batch',
      over: { boundary: 'core-api', call: 'batch', name: 'The answer to POST /d/batch' },
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Lock the next batch for them too',
      now: 'One more locked key',
      text: 'From this batch on, the partner can read new activity. The file is not encrypted twice. Only its key is locked once more.',
      look: {
        text: [
          'file:  <locked>',
          'keys:',
          '  you:      <key, locked for you>',
          '  partner:  <key, locked for them>   new',
        ],
      },
      reads: 'You and your partners',
      locked: true,
      code: 'device/core/crypto/wrap',
    },
  ],
  left: [
    {
      place: 'Their device',
      keeps: 'The public key of each reader.',
      until: 'Until the settings change.',
    },
    {
      place: 'Virtue’s servers',
      keeps: 'The partnership, and the public key of each account.',
      until: 'Until either person ends it.',
    },
    {
      place: 'A browser',
      keeps: 'The private key, which only the partner has.',
      until: 'Until they sign out.',
    },
  ],
};

const alert: Flow = {
  id: 'alert',
  name: 'An alert',
  question: 'How does an email warn a partner if Virtue cannot read the activity?',
  intro:
    'When something is urgent, such as stopping Virtue, the device sends the same news twice: once locked, and once as a short note that the server may read.',
  stops: [
    {
      lane: 0,
      place: 'Rust core',
      action: 'Press Stop',
      now: 'An urgent event',
      text: 'Virtue lets you stop at any time, and tells your partners. A risk of 0.9 or more makes an event urgent.',
      look: { text: ['ts:    1700000000000', 'type:  "user_stop"', 'risk:  0.9'] },
      reads: 'This device',
      code: 'device/core/lifecycle/user-stop',
    },
    {
      lane: 0,
      place: 'Rust core',
      action: 'Copy the few facts that an email needs',
      now: 'A locked event, and an open note',
      text: 'The event goes into the locked file like any other. The note goes beside it, unlocked, because the server has to write an email about it. The upload does not wait for the hour.',
      look: {
        text: [
          'file:           <locked>',
          'notifications:  [{',
          '  ts:    1700000000000,',
          '  type:  "user_stop",',
          '  risk:  0.9',
          '}]',
        ],
      },
      reads: 'The note: Virtue. The file: you and your partners',
      code: 'device/core/upload/enqueue',
    },
    {
      lane: 1,
      place: 'API',
      action: 'Upload both',
      now: 'The note, read by the server',
      text: 'The API stores the locked file first. Then it reads the note and looks up the partners who accepted.',
      look: {
        text: [
          'device:    "My Laptop"',
          'title:     "Device reported user stop."',
          'send to:   partner',
        ],
      },
      reads: 'Virtue reads the note',
      code: 'server/api/device-routes/post-batch',
      over: { boundary: 'core-api', call: 'batch', name: 'POST /d/batch' },
    },
    {
      lane: 1,
      place: 'Email',
      action: 'Write it as an email',
      now: 'An email for each partner',
      text: 'It names the person, the device and what happened. It holds no picture. Amazon delivers it.',
      look: {
        text: ['High risk alert: Sam:', 'Device reported user stop.', '', 'Device: My Laptop'],
      },
      reads: 'Virtue, Amazon and the partner',
      code: 'server/api/alerts/notify',
      over: { boundary: 'api-email', call: 'send', name: 'sendEmail' },
    },
    {
      lane: 2,
      place: 'Inbox, then the web app',
      action: 'Arrive, and lead back to the activity',
      now: 'A reason to talk',
      text: 'The email links to the web app. There the partner’s browser opens the locked file, and shows the stop beside everything else from that day.',
      reads: 'The partner',
      code: 'partner/web/logs/list',
    },
  ],
  left: [
    {
      place: 'Their device',
      keeps: 'Nothing, once the upload has worked.',
      until: 'If an upload fails, the events wait and go out later.',
    },
    {
      place: 'Virtue’s servers',
      keeps:
        'The locked file and its row. The note is used for the email and not saved with the batch.',
      until: '30 days.',
    },
    {
      place: 'A browser',
      keeps: 'An opened copy of the event. The email also stays in the inbox.',
      until: '30 days, or until the reader signs out.',
    },
  ],
};

export const FLOWS: Flow[] = [screenshot, password, partner, alert];
