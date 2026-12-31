import type { Step, View, Walkthrough } from './types';

/** `[path, text]`, and at level 4 the text on the lines to point out in the source. */
type Told = [at: string, text: string, mark?: string[]] | undefined;

/** What a step says at levels 1 to 4. A level left out skips the step. */
function step(id: string, title: string, ...told: [Told, Told, Told, Told]): Step {
  const views: Step['views'] = {};
  told.forEach((view, i) => {
    if (!view) return;
    const [at, text, mark] = view;
    views[(i + 1) as 1 | 2 | 3 | 4] = { at, text, ...(mark && { mark }) } satisfies View;
  });
  return { id, title, views };
}

const signUp: Walkthrough = {
  id: 'sign-up',
  name: 'Signing up, and how keys are made',
  summary: 'Follow a new account from an email address to a pair of keys the server cannot use.',
  steps: [
    step(
      'ask',
      'Ask for an account',
      [
        'person',
        'Someone types their email address into the web app. Virtue sends a link to check that the address is theirs.',
      ],
      [
        'partner/web',
        'The web app asks only for an email address at first. The person who will be monitored and their partners all sign up here, in the same way.',
      ],
      ['partner/web/account', 'The sign up form sends the email address to the API.'],
      [
        'partner/web/account/auth',
        'handleSubmit calls requestSignup with the address and the answer to a check that a person filled in the form.',
        ['await requestSignup('],
      ],
    ),
    step(
      'link',
      'Send a link',
      undefined,
      ['server/email', 'The API emails a link that works for 24 hours.'],
      [
        'server/api/auth',
        'If the address already has an account, its owner gets an email that says so. The web app shows the same message either way, so nobody can find out who uses Virtue.',
      ],
      [
        'server/api/auth/signup-request',
        'The route makes a random token, stores only its hash, and emails the token inside a link.',
      ],
    ),
    step(
      'derive',
      'Turn the password into two keys',
      [
        'person',
        'The person opens the link and chooses a password. The password never leaves the browser.',
      ],
      [
        'partner/web',
        'The web app turns the password into two keys. One proves who the person is. The other locks their private key.',
      ],
      [
        'partner/web/session',
        'The browser runs the password through a slow function on purpose, so guessing passwords is slow too. Then it splits the result in two.',
      ],
      [
        'partner/web/session/derive',
        'derivePasswordMaterial runs Argon2id once. Then it derives the login key and the wrapping key from the result. Neither one reveals the other.',
      ],
    ),
    step(
      'pairs',
      'Make the key pairs',
      undefined,
      undefined,
      [
        'partner/web/session',
        'The browser makes the person’s key pairs. Anyone may use a public key to lock something, and only the private key opens it.',
      ],
      [
        'partner/web/session/new-account',
        'newAccountKeys makes an X25519 pair and an X-Wing pair. X-Wing is also safe against future quantum computers. Each private key is encrypted with the wrapping key.',
        ["newEncryptedKeyPair(wrappingKey, 'x25519')", 'newXWingKeys(wrappingKey)'],
      ],
    ),
    step(
      'store',
      'Store what the server may have',
      [
        'server',
        'The server keeps the public key, and the private key in a locked form it cannot open. A forgotten password therefore cannot be used to get old activity back.',
      ],
      [
        'server/api',
        'The API stores a hash of the login key, the public keys and the encrypted private keys. The password and the wrapping key are never sent.',
      ],
      [
        'server/api/auth',
        'The API checks the token from the email, creates the account and signs the person in.',
      ],
      [
        'server/api/auth/signup',
        'The route hashes the login key once more before storing it, then creates the user, uses up the token and starts a session.',
        ['await hashPasswordAuth(', 'await createUser(', 'await createSession('],
      ],
    ),
    step(
      'row',
      'A row in the database',
      undefined,
      [
        'server/d1',
        'The account is one row in the database. Someone who copied the whole database could still not read any activity.',
      ],
      ['server/d1/accounts', 'The account tables hold the user, the session and the used token.'],
      [
        'server/d1/accounts/users',
        'The users table shows what the server knows about a person: an email address, a hash, a public key and an encrypted private key.',
        ['pub_key', 'priv_key'],
      ],
    ),
  ],
};

const partner: Walkthrough = {
  id: 'partner',
  name: 'Adding a partner',
  summary: 'Follow an invitation until the partner can open new activity.',
  steps: [
    step(
      'invite',
      'Choose someone',
      ['person', 'The person chooses someone they trust and types that person’s email address.'],
      [
        'partner/web',
        'The person adds a partner in the web app. Only the person being monitored can start this.',
      ],
      [
        'partner/web/partners',
        'The Partners page asks for an email address and sends it to the API.',
      ],
      [
        'partner/web/partners/list',
        'The Partners page lists the invite as pending until it is accepted.',
      ],
    ),
    step(
      'send',
      'Send the invite',
      ['server', 'Virtue emails the invitation. Nothing is shared yet.'],
      [
        'server/api',
        'The API records a partnership that is pending, and emails a link that works for 7 days.',
      ],
      ['server/api/partners', 'A pending partnership shares nothing. It only holds the place.'],
      [
        'server/api/partners/invite',
        'The route stores the hash of a new token, creates the partnership and sends the email with the token in its link.',
        ['await createEmailToken(', 'await createPartner(', 'await sendEmail('],
      ],
    ),
    step(
      'accept',
      'The partner accepts',
      ['partner', 'The partner opens the link, signs in or signs up, and accepts.'],
      [
        'partner/web',
        'The link opens the web app. A partner needs an account, because an account is what gives them keys.',
      ],
      [
        'partner/web/partners',
        'The invite page accepts the invite once the partner is signed in. A first time partner also chooses how often to get a summary.',
      ],
      [
        'partner/web/partners/accept',
        'InviteAccept calls acceptInvite with the token from the link.',
        ['acceptInvite(token)'],
      ],
    ),
    step(
      'record',
      'Record the answer',
      undefined,
      [
        'server/d1',
        'The partnership changes from pending to accepted, and the person gets an email that says so.',
      ],
      ['server/api/partners', 'The API marks the partnership as accepted and uses up the link.'],
      [
        'server/api/partners/accept',
        'acceptPartner writes the partner’s user ID onto the row. That is what makes their public key count from now on.',
        ['await acceptPartner('],
      ],
    ),
    step(
      'settings',
      'Tell the devices',
      [
        'device',
        'The person’s devices learn about the new partner the next time they send something.',
      ],
      [
        'server/api',
        'The API answers every upload with fresh settings, and those now hold the partner’s public key.',
      ],
      [
        'server/api/device-routes',
        'The settings list a public key for each person who may read this device. Nobody has to touch the device.',
      ],
      [
        'server/api/device-routes/settings',
        'buildDeviceSettings puts the owner and every accepted partner in the list of keys.',
      ],
    ),
    step(
      'adopt',
      'The device takes the new settings',
      undefined,
      undefined,
      ['device/core/upload', 'The core saves the settings that came back with its upload.'],
      [
        'device/core/upload/commit-batch',
        'commit_batch stores the settings from the response. The next batch is built from them.',
        ['settings'],
      ],
    ),
    step(
      'wrap',
      'Lock the next batch for them too',
      [
        'partner',
        'From the next upload on, the partner can open new activity. Older activity was never locked for them, so it stays closed.',
      ],
      [
        'device/core',
        'The core locks the key of each new batch for the partner as well. Batches sent earlier have no key for them.',
      ],
      [
        'device/core/crypto',
        'The batch key is locked once more, with the partner’s public key. The file itself is not encrypted again.',
      ],
      [
        'device/core/crypto/wrap',
        'wrap_batch_key_for_recipient runs once for each reader, and the new partner is now one of them.',
      ],
    ),
  ],
};

const alert: Walkthrough = {
  id: 'alert',
  name: 'An alert, from the device to an email',
  summary:
    'Follow something urgent: the person stops monitoring, and their partners hear about it.',
  steps: [
    step(
      'stop',
      'The person stops monitoring',
      [
        'person',
        'A person can stop monitoring at any time. Virtue lets them, and it tells their partners.',
      ],
      [
        'device/apps',
        'The person presses Stop in the app. The app passes the request on and does not decide anything itself.',
      ],
      ['device/core/requests', 'The app sends the core a small JSON request to stop.'],
      ['device/core/requests/handle', 'handle_json reads the request and passes it to the daemon.'],
    ),
    step(
      'record',
      'Record it as urgent',
      ['device', 'The device records that monitoring stopped, and marks it as urgent.'],
      [
        'device/core',
        'The core records the stop with a high risk score. It takes no more screenshots until the person resumes.',
      ],
      [
        'device/core/lifecycle',
        'The tamper checks record the stop, so the quiet time after it is not also counted as tampering.',
      ],
      [
        'device/core/lifecycle/user-stop',
        'note_user_stop queues a UserStop event with a risk of 0.9, which is the level of an alert.',
        ['EXTRA_HIGH_RISK, UploadKind::UserStop', 'state.monitoring_stopped = true'],
      ],
    ),
    step(
      'urgent',
      'Do not wait for the hour',
      undefined,
      undefined,
      [
        'device/core/upload',
        'An event of 90% or more sends the batch at the next chance and does not wait for the timer.',
      ],
      [
        'device/core/upload/enqueue',
        'enqueue sets force_flush for an event this risky. It also attaches the words of the alert, because the server cannot read the event itself.',
        ['encode_pending(', 'state.force_flush = true'],
      ],
    ),
    step(
      'send',
      'Send the batch with a note',
      [
        'server',
        'The device sends its activity, encrypted as always, with a short note that the server may read.',
      ],
      [
        'server/api',
        'The batch arrives as usual. Beside the encrypted file is a list of alerts, each with a title and some details.',
      ],
      [
        'server/api/device-routes',
        'The batch route stores the file first. Then it handles the alerts, so a failed email cannot lose the activity.',
      ],
      [
        'server/api/device-routes/post-batch',
        'The handler goes through the notifications after the batch is saved. An error in one is ignored, because the batch itself has already arrived.',
        ['for (const notification of notifications)', 'await notifyPartnersAboutRiskLog('],
      ],
    ),
    step(
      'email',
      'Email each partner',
      [
        'partner',
        'Each partner gets an email that says monitoring stopped. What happens next is a conversation, not something the software does.',
      ],
      ['server/email', 'Each partner who accepted gets an email right away.'],
      [
        'server/api/alerts',
        'The API looks up the partners who accepted and writes to each of them.',
      ],
      [
        'server/api/alerts/notify',
        'notifyPartnersAboutRiskLog fills in the alert template and calls sendEmail for each partner.',
        [
          'listAcceptedNotificationTargetsForUser(',
          'renderTamperAlertTemplate(',
          'await sendEmail(',
        ],
      ],
    ),
    step(
      'deliver',
      'Deliver it',
      undefined,
      undefined,
      [
        'server/email/send',
        'Every email goes out through one function, which first checks that the address is known to work.',
      ],
      [
        'server/email/send/send-email',
        'sendEmail skips an address that has bounced for good, and tries again when the mail service has a short failure.',
      ],
    ),
  ],
};

const newDevice: Walkthrough = {
  id: 'new-device',
  name: 'Signing in on a new device',
  summary: 'Follow a sign-in from the password to the first upload.',
  steps: [
    step(
      'type',
      'Sign in to the app',
      [
        'person',
        'The person installs the app and signs in with the email and password of their account.',
      ],
      ['device/apps', 'The app shows the form and hands the email and password to the core.'],
      [
        'device/core/requests',
        'The app sends a sign-in request to the core, as it does for everything else.',
      ],
      ['device/core/requests/handle', 'handle_json takes the login request, like every other one.'],
    ),
    step(
      'login',
      'Prove who it is',
      ['device', 'The device proves that it knows the password without sending it.'],
      [
        'device/core',
        'The core turns the password into a login key and registers this device with the API.',
      ],
      [
        'device/core/auth',
        'The sign-in module asks the API to register the device, and gives it the ID it had before, if it remembers one.',
      ],
      [
        'device/core/auth/login',
        'login calls register_device. If an old session is still active, it sends what was queued and signs that session out.',
        ['api.register_device(', 'flush_pending_batch(', 'logout(state, api)'],
      ],
    ),
    step(
      'derive',
      'Derive the login key',
      undefined,
      undefined,
      [
        'device/core/crypto',
        'The core derives the same login key as the web app would. Both must agree on every byte, or nobody could sign in on their devices.',
      ],
      [
        'device/core/crypto/password',
        'derive_password_auth uses the salt and the settings that the API gave for this email address.',
      ],
    ),
    step(
      'register',
      'Register the device',
      ['server', 'The server adds the device to the account and gives it a token of its own.'],
      [
        'server/api',
        'The API checks the login key, adds the device, and answers with a token and settings.',
      ],
      [
        'server/api/device-routes',
        'The device gets its own token. It can upload with it, but it cannot read activity or change the account.',
      ],
      [
        'server/api/device-routes/register',
        'The route restores a device this account already owns, and otherwise creates a new one. Then it answers with a token and the public keys to encrypt to.',
        ['verifyUserCredentials(', 'await restoreDevice(', 'await createDevice('],
      ],
    ),
    step(
      'start',
      'Start at once',
      ['device', 'The device takes its first screenshot right away.'],
      [
        'device/core',
        'The core saves the token, forgets the password and takes a first screenshot.',
      ],
      ['device/core/screenshot', 'With no next time saved, a screenshot is due immediately.'],
      [
        'device/core/screenshot/plan',
        'plan treats a missing next_screenshot_at_ms as due now, so the first pass after a sign-in takes a screenshot.',
        ['.is_none_or('],
      ],
    ),
    step(
      'proof',
      'Show that it works',
      [
        'partner',
        'Within minutes the person and their partners can see that the new device is working.',
      ],
      [
        'partner/web',
        'The first uploads do not wait for the hour, so the web app soon shows the device online.',
      ],
      [
        'device/core/upload',
        'The first three batches after a sign-in go out without waiting for the timer.',
      ],
      [
        'device/core/upload/plan-batch',
        'plan_batch asks batch_due_at_ms whether the batch is due, and that says yes for the first three batches.',
        ['batch_due_at_ms('],
      ],
    ),
  ],
};

const release: Walkthrough = {
  id: 'release',
  name: 'A release',
  summary: 'Follow a change from the staging branch to people’s devices and the website.',
  steps: [
    step(
      'staging',
      'Try it first',
      [
        'device',
        'Every change is first tried in test versions of the apps, which use a separate test server.',
      ],
      [
        'device/apps',
        'Merging into the staging branch builds test versions of every app and updates the test servers.',
      ],
      [
        'device/apps/builds',
        'The branch decides what a build is. Any branch but main makes a dev build.',
      ],
      [
        'device/apps/builds/channel',
        'virtue_release_channel answers dev for every branch but main.',
        ['main)', "printf 'stable\\n'"],
      ],
    ),
    step(
      'server-url',
      'Fix the server into the build',
      undefined,
      undefined,
      [
        'device/apps/builds',
        'A dev build uses the staging server, so testing never touches real accounts.',
      ],
      [
        'device/apps/builds/server-url',
        'default_api_base_url picks the server while the core compiles.',
      ],
    ),
    step(
      'merge',
      'Merge into main',
      [
        'server',
        'When the test versions work, a person approves the release. That one step updates the servers and builds the apps.',
      ],
      [
        'server/api',
        'Merging staging into main is the release. It updates the API and the web app and builds the stable apps. Database changes are run by hand before the merge.',
      ],
      [
        'server/d1/accounts',
        'The deploy does not change the database. Someone runs the migrations before merging, so each one must also suit the code that is still running.',
      ],
      [
        'server/d1/accounts/users',
        'A migration is a plain SQL file such as this one. Adding to a table is safe. Renaming or removing a column takes two releases.',
      ],
    ),
    step(
      'publish',
      'Publish the apps',
      ['device', 'The new versions reach people’s devices, each in the way its platform allows.'],
      [
        'device/apps',
        'Linux and Android files go to GitHub, macOS has its own update feed, Windows uses the Microsoft Store and iOS uses TestFlight.',
      ],
      [
        'device/apps/builds',
        'All apps share one version number, kept in one file. Android and Apple also need build numbers that only go up.',
      ],
      [
        'device/apps/builds/version-code',
        'A release gets ANDROID_VERSION_CODE times 1000. Dev builds use the numbers below it.',
        ['code * 1000', '(code - 1) * 1000'],
      ],
    ),
    step(
      'site',
      'Update the website',
      undefined,
      [
        'server/landing',
        'The website waits until every app has been uploaded. Then it offers the new version.',
      ],
      [
        'server/landing/releases',
        'The website reads the list of releases from GitHub when it is built.',
      ],
      [
        'server/landing/releases/sync',
        'syncReleaseData asks GitHub again and again until each platform has its file.',
      ],
    ),
    step(
      'reveal',
      'Show the new help pages',
      undefined,
      undefined,
      [
        'server/landing/gating',
        'Help text for this version was already written and held back. Now that the version is stable, it appears.',
      ],
      [
        'server/landing/gating/released',
        'isReleased compares the version on a held page with the stable one.',
      ],
    ),
  ],
};

export const WALKTHROUGHS: Walkthrough[] = [
  {
    id: 'screenshot',
    name: 'A screenshot, from capture to a partner’s screen',
    summary: 'Follow one screenshot through the whole system. This is the main thing Virtue does.',
    steps: [
      {
        id: 'wake',
        title: 'It is time for a screenshot',
        views: {
          1: {
            at: 'device',
            text: 'The app on a person’s device takes a screenshot at a random moment, about once every five minutes. Nobody can tell when the next one will come.',
          },
          2: {
            at: 'device/core',
            text: 'The Rust core has been asleep. It wakes up because a screenshot is due, and asks the client app for one.',
          },
          3: {
            at: 'device/core/daemon',
            text: 'The daemon loop wakes at the time it saved earlier. It locks and reads the state, checks that it did not wake up late, and moves on to the capture phases.',
          },
          4: {
            at: 'device/core/daemon/run-phases',
            text: 'run_forever wakes up and calls the tick, which reaches run_phases. The tamper check goes first, so a gap is noticed even if the capture then fails.',
            mark: ['lifecycle::tick(', 'self.run_capture_phases('],
          },
        },
      },
      {
        id: 'plan',
        title: 'Should it take one now?',
        views: {
          3: {
            at: 'device/core/screenshot',
            text: 'The screenshot module checks that one is due and that the screen is not locked. It draws the time of the next one now, at random.',
          },
          4: {
            at: 'device/core/screenshot/plan',
            text: 'plan returns a CapturePlan holding the fingerprint of the last uploaded screenshot. If the screen is locked, it queues a skipped event and returns nothing.',
            mark: ['is_locked_or_screensaver()', 'Some(draw_next_screenshot_at_ms('],
          },
        },
      },
      {
        id: 'capture',
        title: 'Take the screenshot',
        views: {
          2: {
            at: 'device/apps',
            text: 'The client app asks the operating system for the picture and passes it to the core. This is one of the few things each platform has to do for itself.',
          },
          3: {
            at: 'device/apps/hooks',
            text: 'The core calls the platform hook. On Linux this runs a screenshot tool, and on Android it goes through the Accessibility service.',
          },
          4: {
            at: 'device/apps/hooks/take-screenshot',
            text: 'capture_and_process calls take_screenshot on the ScreenshotHooks trait. An error here has a meaning of its own: nothing to capture, a screen that blocks screenshots, or a real failure.',
            mark: ['fn take_screenshot('],
          },
        },
      },
      {
        id: 'changed',
        title: 'Has anything changed?',
        views: {
          4: {
            at: 'device/core/screenshot/fingerprint',
            text: 'The new screen is compared with the last uploaded one. If they match, the capture ends here as a skipped event, which saves an upload that would show nothing new.',
          },
        },
      },
      {
        id: 'rate',
        title: 'Rate it while the detail is there',
        views: {
          3: {
            at: 'device/core/screenshot',
            text: 'The module rates how likely the picture is to be explicit. The rating has to come first, because the next steps remove the detail it needs.',
          },
          4: {
            at: 'device/core/screenshot/classify',
            text: 'classify_image looks for skin tones and runs the image model only if it finds enough. The result is a risk from 0 to 1, stored next to the picture.',
            mark: ['contribution <= SKIN_GATE', 'Self::run_inference('],
          },
        },
      },
      {
        id: 'hide',
        title: 'Hide the private detail',
        views: {
          1: {
            at: 'device',
            text: 'Still on the device, the app rates the screenshot, blacks out the text it finds and blurs the rest. What is left shows the kind of thing on the screen, not what it said.',
          },
          2: {
            at: 'device/core',
            text: 'The core rates the picture, blacks out its text, and shrinks and blurs it. The sharp original is thrown away.',
          },
          3: {
            at: 'device/apps/text',
            text: 'Text recognition finds the words on the screen so the core can black them out. It runs on the device.',
          },
          4: {
            at: 'device/core/screenshot/redact',
            text: 'redact_text_regions draws a black box over each piece of text that was found.',
            mark: ['img.put_pixel('],
          },
        },
      },
      {
        id: 'shrink',
        title: 'Shrink and blur it',
        views: {
          4: {
            at: 'device/core/screenshot/shrink',
            text: 'process_image makes each side eight times smaller, blurs it and saves a small WebP. From here on, this is the only copy.',
            mark: ['decoded.resize_exact(', 'resized.blur(', 'webp::Encoder'],
          },
        },
      },
      {
        id: 'queue',
        title: 'Put it in the queue',
        views: {
          3: {
            at: 'device/core/upload',
            text: 'The screenshot becomes an event in the upload queue. The queue is saved to disk, so it survives a restart or a day without internet.',
          },
          4: {
            at: 'device/core/upload/enqueue',
            text: 'commit calls enqueue, which encodes the event and pushes it on the queue. A risk of 90% or more marks the batch as urgent, so it does not wait for the hour.',
            mark: ['pending_batch_events.push(', 'state.force_flush = true'],
          },
        },
      },
      {
        id: 'encrypt',
        title: 'Encrypt a batch',
        views: {
          1: {
            at: 'device',
            text: 'About once an hour the app encrypts what it recorded, so that only the people the person chose can open it. The keys to open it never reach Virtue’s servers in a form they can use.',
          },
          2: {
            at: 'device/core',
            text: 'About once an hour the core packs its events into a batch, encrypts it with a fresh key, and locks that key to each reader: the person, and each partner.',
          },
          3: {
            at: 'device/core/crypto',
            text: 'A new random key encrypts the batch. Then the key itself is locked once for each reader, with that reader’s public key. One file, and a separate way in for each person.',
          },
          4: {
            at: 'device/core/upload/build-upload',
            text: 'build_upload packs with msgpack, compresses with gzip, and calls encrypt_batch_blob. Then it calls wrap_batch_key_for_recipient once for each reader.',
            mark: ['crypto.encrypt_batch_blob(', 'crypto.wrap_batch_key_for_recipient('],
          },
        },
      },
      {
        id: 'send',
        title: 'Send it',
        views: {
          3: {
            at: 'device/core/api-client',
            text: 'The API client sends the encrypted file, along with a few details the server may see: the times, how many events are high or medium risk, and any alert.',
          },
          4: {
            at: 'device/core/upload/execute-batch',
            text: 'execute_batch calls upload_batch on ApiTransport. If it fails, the events stay in the queue and the core tries again later.',
            mark: ['api.upload_batch('],
          },
        },
      },
      {
        id: 'store',
        title: 'Store what cannot be read',
        views: {
          1: {
            at: 'server',
            text: 'The server keeps the encrypted file. It knows who sent it and when, but it has no way to open it.',
          },
          2: {
            at: 'server/api',
            text: 'The API writes the file to file storage and a row about it to the database. If the device sent an alert, the API emails the partners now.',
          },
          3: {
            at: 'server/api/device-routes',
            text: 'The batch route checks the device token, stores the file and the row, sends any alerts, and answers with fresh settings for the device.',
          },
          4: {
            at: 'server/api/device-routes/post-batch',
            text: 'The handler writes the file to R2 first and the row to D1 second, so a row never points at a missing file. If the device was deleted in the meantime, it removes the file again.',
            mark: ['await putObject(', 'await createBatch(', 'await deleteObject('],
          },
        },
      },
      {
        id: 'fetch',
        title: 'A partner opens the web app',
        views: {
          2: {
            at: 'server/r2',
            text: 'A partner opens the web app. It asks the API what is new, then downloads the encrypted files from file storage.',
          },
          3: {
            at: 'server/api/data-route',
            text: 'The API lists the batches this partner may see. With each one comes the batch key, locked to this partner alone.',
          },
          4: {
            at: 'server/api/data-route/get-data',
            text: 'GET /data finds the people who share with this partner, lists their batches since the last sync, and picks out the partner’s own wrapped key for each.',
            mark: ['listVisibleOwnerIds(c', 'wrappedKeyForUser(batch'],
          },
        },
      },
      {
        id: 'sync',
        title: 'Find what is new',
        views: {
          3: {
            at: 'partner/web/cache',
            text: 'The log cache shows what it already has at once. Then it downloads and decrypts the batches it has not seen, newest first.',
          },
          4: {
            at: 'partner/web/cache/fetch-decrypt',
            text: 'fetchAndDecrypt runs 24 batches at a time in a worker, and sends results to the page while it works.',
            mark: ['await decryptAndFlattenBatch('],
          },
        },
      },
      {
        id: 'open',
        title: 'Open it in the browser',
        views: {
          1: {
            at: 'partner',
            text: 'The partner’s own browser opens the file with their key, and shows the blurred screenshot. Now they can talk about it.',
          },
          2: {
            at: 'partner/web',
            text: 'The web app decrypts the batch inside the partner’s browser, keeps the result in a local database, and shows the blurred screenshot.',
          },
          3: {
            at: 'partner/web/decrypt',
            text: 'The partner’s private key opens the batch key, and the batch key opens the file. This is the core’s work done backwards, in TypeScript.',
          },
          4: {
            at: 'partner/web/decrypt/flatten',
            text: 'decryptAndFlattenBatch downloads the file, opens the key with unwrapBatchKey, decrypts, unzips, and unpacks the events.',
            mark: ['await openBatchKey(', 'await decryptBatch(', 'await decompressGzip('],
          },
        },
      },
      {
        id: 'show',
        title: 'Show it',
        views: {
          3: {
            at: 'partner/web/logs',
            text: 'The Logs page shows the blurred screenshot with its time, its device and its level of concern.',
          },
          4: {
            at: 'partner/web/logs/gallery',
            text: 'LogsGallery lays out the screenshots, and EventImage reads each picture from the local database.',
            mark: ['loadEventImage('],
          },
        },
      },
    ],
  },
  signUp,
  partner,
  alert,
  newDevice,
  release,
];
