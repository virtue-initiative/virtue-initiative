import type { Edge, Node } from './types';

const core = 'client/core/src';

const coreNode: Node = {
  id: 'core',
  name: 'Rust core',
  short: 'Decides what to record, protects it, and sends it.',
  at: [0, 1],
  body: [
    'The core is one Rust library that every client app uses. It decides when to take a screenshot, rates and blurs it, notices tampering, encrypts what it recorded and uploads it. A platform app hands it raw screen data and a few signals from the operating system, and the core owns everything else.',
    'It is built around one loop. The loop sleeps until something is due, takes one pass through its phases in a fixed order, saves its state and sleeps again.',
  ],
  why: {
    text: 'One loop that does one thing at a time is much easier to reason about than several threads sharing state, and nothing here needs to be faster.',
    decision: '0002-one-sequential-daemon-loop',
  },
  specs: ['CORE-001', 'CORE-015'],
  code: [{ file: `${core}/lib.rs` }],
  docs: [
    { label: 'Architecture of the core', file: 'client/core/architecture.md' },
    { label: 'Core spec', file: 'client/core/SPEC.md' },
  ],
  children: [
    {
      id: 'daemon',
      name: 'Daemon loop',
      short: 'Wakes up, runs each phase in order, sleeps again.',
      at: [1, 0],
      body: [
        'The daemon is the spine of the core. Each pass locks the state file, reads the state, runs every phase in turn and writes the state back. The modules around it are plain functions that take their own piece of the state.',
        'After a pass it works out the earliest time anything is due and sleeps until then, for 60 seconds at most. A request from the app wakes it early.',
      ],
      specs: ['CORE-015', 'CORE-020'],
      tests: ['client/core/tests/scheduling.rs', 'client/core/tests/scenarios.rs'],
      code: [{ file: `${core}/daemon.rs` }],
      children: [
        {
          id: 'run-forever',
          name: 'run_forever',
          short: 'The loop itself.',
          at: [0, 0],
          body: [
            'Waits for the next wakeup or a request, then runs a tick. This is what a platform app starts when monitoring begins.',
          ],
          code: [{ file: `${core}/daemon.rs`, find: 'pub fn run_forever' }],
          specs: ['CORE-020'],
        },
        {
          id: 'tick-once',
          name: 'tick_once',
          short: 'One pass, for a platform that owns the timer.',
          at: [0, 1],
          body: [
            'Runs a single pass and returns. iOS needs this, because its Safari extension only runs when the browser calls it and cannot keep a loop alive.',
          ],
          code: [{ file: `${core}/daemon.rs`, find: 'pub fn tick_once' }],
          specs: ['CORE-015'],
        },
        {
          id: 'run-phases',
          name: 'run_phases',
          short: 'The order everything happens in.',
          at: [1, 0],
          body: [
            'The best function to read first. It checks for tampering, runs the capture phases, starts or finishes a DNS filter check, and then runs the upload phases. While monitoring is stopped it records nothing new and only sends what is already queued.',
          ],
          code: [{ file: `${core}/daemon.rs`, find: 'fn run_phases' }],
          specs: ['CORE-015', 'CORE-033'],
          tests: ['client/core/tests/stopped.rs'],
        },
        {
          id: 'locked-state',
          name: 'with_locked_state',
          short: 'Reads and writes the state under a file lock.',
          at: [1, 1],
          body: [
            'Every change to the state goes through here. It takes the lock on the state file, reads the newest copy, and lets the caller change it. The lock matters most on iOS, where the app and the Safari extension are two processes sharing one file.',
          ],
          code: [{ file: `${core}/daemon.rs`, find: 'fn with_locked_state<R>' }],
          specs: ['CORE-016'],
        },
        {
          id: 'next-wakeup',
          name: 'compute_next_wakeup',
          short: 'Picks how long to sleep.',
          at: [2, 0],
          body: [
            'Takes the earliest of the next screenshot, heartbeat, DNS filter check and upload. The result is saved, and the next pass compares the real time with it to see whether the daemon woke up late.',
          ],
          code: [{ file: `${core}/daemon.rs`, find: 'fn compute_next_wakeup' }],
          specs: ['CORE-020'],
          tests: ['client/core/tests/scheduling.rs'],
        },
      ],
      edges: [
        {
          from: 'device/core/daemon/run-forever',
          to: 'device/core/daemon/run-phases',
          label: 'each wakeup',
        },
        {
          from: 'device/core/daemon/tick-once',
          to: 'device/core/daemon/locked-state',
          label: 'one pass',
        },
        {
          from: 'device/core/daemon/run-phases',
          to: 'device/core/daemon/next-wakeup',
          label: 'then',
        },
      ],
    },
    {
      id: 'screenshot',
      name: 'Screenshots',
      short: 'Takes a screenshot, rates it, blacks out text, blurs it.',
      at: [0, 1],
      body: [
        'Decides whether a screenshot is due, asks the platform for one, and turns it into something safe to keep. If the screen has barely changed since the last upload, it records a small "skipped" event instead.',
        'The screenshot is rated first, while the detail is still there. Then its text is blacked out, and it is shrunk and blurred. The original never leaves this module.',
      ],
      specs: ['CORE-003', 'CORE-004', 'CORE-038'],
      tests: ['client/core/tests/scenarios.rs', 'client/core/tests/protected_screen.rs'],
      code: [
        { file: `${core}/module/screenshot.rs` },
        { file: `${core}/module/screenshot/risk_classifier.rs` },
        { file: `${core}/module/screenshot/image_pipeline.rs` },
      ],
      children: [
        {
          id: 'plan',
          name: 'plan',
          short: 'Is a screenshot due, and is the screen unlocked?',
          at: [0, 0],
          body: [
            'Returns a plan if a screenshot is due, and draws a random time for the next one. Every second has the same chance of being chosen, so nobody can guess when the next one comes. A locked screen or a screensaver is recorded as skipped.',
          ],
          code: [
            { file: `${core}/module/screenshot.rs`, find: 'pub fn plan(' },
            { file: `${core}/module/screenshot.rs`, find: 'fn draw_next_screenshot_at_ms' },
          ],
          specs: ['CORE-003'],
          tests: ['client/core/tests/scenarios.rs'],
        },
        {
          id: 'capture',
          name: 'capture_and_process',
          short: 'Runs the steps from raw screen to small image.',
          at: [1, 0],
          body: [
            'Takes the screenshot through the platform hook, decodes it once, and passes that one copy through each step below. It returns an outcome and changes no state. A panic inside it is caught and becomes a failed capture, so one bad image cannot stop the daemon.',
          ],
          code: [
            { file: `${core}/module/screenshot.rs`, find: 'pub fn capture_and_process(' },
            { file: `${core}/module/screenshot.rs`, find: 'fn capture_and_process_inner(' },
          ],
          specs: ['CORE-003', 'CORE-004'],
        },
        {
          id: 'fingerprint',
          name: 'changed',
          short: 'Has the screen changed since the last upload?',
          at: [0, 1],
          body: [
            'Shrinks the screen to a small grayscale grid and compares it with the grid of the last uploaded screenshot. Comparing with the last upload, and not the last capture, means slow changes add up and are caught.',
          ],
          code: [
            { file: `${core}/module/screenshot/fingerprint.rs`, find: 'pub fn changed(' },
            {
              file: `${core}/module/screenshot/fingerprint.rs`,
              find: 'pub fn fingerprint_from_image',
            },
          ],
          specs: ['CORE-003'],
        },
        {
          id: 'classify',
          name: 'classify_image',
          short: 'Gives the screenshot a risk from 0 to 1.',
          at: [1, 1],
          body: [
            'A quick check for skin tones runs first. Only when it finds enough does the slower image model run. Most screens are text, so most never reach the model.',
            'Behind a feature flag, classify_regions finds the photos on the screen and rates each one by itself.',
          ],
          code: [
            { file: `${core}/module/screenshot/risk_classifier.rs`, find: 'pub fn classify_image' },
            {
              file: `${core}/module/screenshot/risk_classifier.rs`,
              find: 'pub fn classify_regions',
            },
            {
              file: `${core}/module/screenshot/image_regions.rs`,
              find: 'pub fn extract_regions_tagged',
            },
          ],
          specs: ['CORE-004', 'API-061'],
        },
        {
          id: 'redact',
          name: 'redact_text_regions',
          short: 'Draws a black box over every piece of text.',
          at: [2, 1],
          body: [
            'Text recognition says where the text is, and this fills each of those boxes with black. If the recognition fails, the screenshot goes on without the boxes, and the shrinking and blurring that follow are what hide the text.',
          ],
          code: [
            { file: `${core}/module/screenshot.rs`, find: 'pub fn redact_text_regions' },
            { file: `${core}/module/screenshot.rs`, find: 'fn redact_if_ocr' },
          ],
          specs: ['CORE-004', 'CLIENT-019'],
        },
        {
          id: 'shrink',
          name: 'process_image',
          short: 'Shrinks eight times on each side, blurs, saves as WebP.',
          at: [2, 0],
          body: [
            'A 1920 by 1080 screen becomes 240 by 135. Large shapes and colors survive, and fine detail does not. It shrinks before it blurs because blurring at full size would need far more memory.',
          ],
          code: [
            { file: `${core}/module/screenshot/image_pipeline.rs`, find: 'pub fn process_image' },
          ],
          specs: ['CORE-004'],
        },
        {
          id: 'commit',
          name: 'commit',
          short: 'Writes the outcome into the state and queues an event.',
          at: [3, 0],
          body: [
            'The only one of these functions that changes state after a capture. It hands an event to the upload queue, whether that is the screenshot, a skipped event or a blocked screen, and remembers the fingerprint for next time.',
          ],
          code: [{ file: `${core}/module/screenshot.rs`, find: 'pub fn commit(' }],
          specs: ['CORE-003', 'CORE-038'],
          tests: ['client/core/tests/protected_screen.rs'],
        },
      ],
      edges: [
        { from: 'device/core/screenshot/plan', to: 'device/core/screenshot/capture', label: 'due' },
        {
          from: 'device/core/screenshot/capture',
          to: 'device/core/screenshot/fingerprint',
          label: '1',
        },
        {
          from: 'device/core/screenshot/capture',
          to: 'device/core/screenshot/classify',
          label: '2',
        },
        { from: 'device/core/screenshot/capture', to: 'device/core/screenshot/redact', label: '3' },
        { from: 'device/core/screenshot/capture', to: 'device/core/screenshot/shrink', label: '4' },
        {
          from: 'device/core/screenshot/shrink',
          to: 'device/core/screenshot/commit',
          label: 'outcome',
        },
      ],
    },
    {
      id: 'lifecycle',
      name: 'Tamper checks',
      short: 'Notices when the daemon was not running and should have been.',
      at: [1, 1],
      body: [
        'The daemon knows when it meant to wake up. If it wakes much later, something kept it from running. This module first looks for an honest reason, such as the computer being asleep or the person being signed out, and records a gap only when it finds none.',
        'It also records when the person stops or resumes monitoring, and when the daemon restarts again and again.',
      ],
      specs: ['CORE-002', 'CORE-033', 'CORE-019'],
      tests: ['client/core/tests/tamper.rs', 'client/core/tests/stopped.rs'],
      code: [{ file: `${core}/module/lifecycle.rs` }],
      docs: [{ label: 'How tampering is noticed', file: 'client/core/tampering.md' }],
      children: [
        {
          id: 'tick',
          name: 'tick',
          short: 'Compares the time now with the planned wakeup.',
          at: [0, 0],
          body: [
            'Works out how late the wakeup is, looks for a sign-in, sign-out or suspend that explains it, and alerts when one gap is over 2 minutes or recent gaps add up to more than 5.',
          ],
          code: [{ file: `${core}/module/lifecycle.rs`, find: 'pub fn tick(' }],
          specs: ['CORE-002'],
          tests: ['client/core/tests/tamper.rs'],
        },
        {
          id: 'session-events',
          name: 'note_session_events',
          short: 'Records sign-ins and sign-outs of the computer.',
          at: [1, 0],
          body: ['Queues an event when the operating system reports a new sign-in or sign-out.'],
          code: [{ file: `${core}/module/lifecycle.rs`, find: 'pub fn note_session_events' }],
          specs: ['CORE-006'],
        },
        {
          id: 'user-stop',
          name: 'note_user_stop',
          short: 'Records that the person stopped monitoring.',
          at: [0, 1],
          body: [
            'Stopping is always allowed, and it is never silent. Partners get an alert that says so, and the time that follows is not also counted as tampering.',
          ],
          code: [
            { file: `${core}/module/lifecycle.rs`, find: 'pub fn note_user_stop' },
            { file: `${core}/module/lifecycle.rs`, find: 'pub fn note_user_start' },
          ],
          specs: ['CORE-033', 'CORE-011', 'CORE-022'],
          tests: ['client/core/tests/stopped.rs'],
        },
        {
          id: 'restart',
          name: 'note_restart',
          short: 'Notices the daemon restarting over and over.',
          at: [1, 1],
          body: [
            'Counts restarts in a window of time and records an event when there are too many.',
          ],
          code: [{ file: `${core}/module/lifecycle.rs`, find: 'pub fn note_restart' }],
          specs: ['CORE-019'],
        },
      ],
    },
    {
      id: 'upload',
      name: 'Upload queue',
      short: 'Holds events, builds encrypted batches, sends them.',
      at: [1, 2],
      body: [
        'Every other module adds its events here. When a batch is due, this takes the oldest 200 events or fewer, has them encrypted for each reader, and sends them. Events leave the queue only after the server says it has them.',
        'Batches usually go out on a timer. An event rated 90% or more sends the batch right away. While the screen is locked, batches wait, to save battery.',
      ],
      specs: ['CORE-005', 'BATCH-002'],
      tests: ['client/core/tests/upload.rs', 'client/core/tests/vectors.rs'],
      code: [{ file: `${core}/module/upload.rs` }, { file: `${core}/module/upload/batch.rs` }],
      children: [
        {
          id: 'enqueue',
          name: 'enqueue',
          short: 'Adds one event to the queue.',
          at: [0, 0],
          body: [
            'Encodes the event and pushes it onto the saved queue. It does nothing while signed out. A risk of 90% or more also marks the batch as urgent and attaches the text of an alert.',
          ],
          code: [{ file: `${core}/module/upload.rs`, find: 'pub fn enqueue' }],
          specs: ['CORE-005', 'BATCH-003'],
        },
        {
          id: 'plan-batch',
          name: 'plan_batch',
          short: 'Decides whether to send now, and builds the batch.',
          at: [1, 0],
          body: [
            'Checks the timer, the lock screen and the wait after a failure. Then it takes the oldest events, counts how many are high and medium risk, and builds the upload.',
          ],
          code: [{ file: `${core}/module/upload.rs`, find: 'pub fn plan_batch' }],
          specs: ['CORE-005'],
          tests: ['client/core/tests/upload.rs'],
        },
        {
          id: 'build-upload',
          name: 'build_upload',
          short: 'Packs, compresses, encrypts, and wraps the key.',
          at: [1, 1],
          body: [
            'Packs the events with msgpack, compresses them with gzip and encrypts them with a fresh key. Then it wraps that key once for each reader. A reader whose public key is broken is left out, so the others still get the batch.',
          ],
          code: [{ file: `${core}/module/upload/batch.rs`, find: 'pub fn build_upload' }],
          specs: ['BATCH-002', 'BATCH-004', 'BATCH-005'],
          tests: ['client/core/tests/vectors.rs'],
        },
        {
          id: 'execute-batch',
          name: 'execute_batch',
          short: 'Makes the network call.',
          at: [2, 0],
          body: [
            'Sends the batch and reports whether it was uploaded, deferred, or refused because the device is signed out. It changes no state.',
          ],
          code: [{ file: `${core}/module/upload.rs`, find: 'pub fn execute_batch' }],
          specs: ['CORE-005', 'API-038'],
        },
        {
          id: 'commit-batch',
          name: 'commit_batch',
          short: 'Clears sent events, or waits and tries again.',
          at: [3, 0],
          body: [
            'After a success it removes the sent events and stores the fresh settings that came back, which is how a device learns about a new partner. After a failure it keeps them and waits, from 1 second up to 20 minutes.',
          ],
          code: [{ file: `${core}/module/upload.rs`, find: 'pub fn commit_batch' }],
          specs: ['CORE-005'],
          tests: ['client/core/tests/upload.rs'],
        },
      ],
      edges: [
        { from: 'device/core/upload/enqueue', to: 'device/core/upload/plan-batch', label: 'queue' },
        {
          from: 'device/core/upload/plan-batch',
          to: 'device/core/upload/build-upload',
          label: 'events',
        },
        {
          from: 'device/core/upload/plan-batch',
          to: 'device/core/upload/execute-batch',
          label: 'plan',
        },
        {
          from: 'device/core/upload/execute-batch',
          to: 'device/core/upload/commit-batch',
          label: 'outcome',
        },
      ],
    },
    {
      id: 'crypto',
      name: 'Encryption',
      short: 'Encrypts batches and wraps their keys.',
      at: [0, 2],
      body: [
        'A small file with all the encryption the core does. Each batch gets its own random key. That key is then locked separately to each reader with their public key, like one box with several padlocks, each opened by a different person.',
        'The web app has the other half in TypeScript. The two must agree on every byte, and the shared test vectors in batch-format check that they do.',
      ],
      specs: ['BATCH-002', 'BATCH-005', 'BATCH-008'],
      tests: ['client/core/tests/vectors.rs', 'client/core/tests/properties.rs'],
      code: [{ file: `${core}/crypto.rs` }],
      docs: [
        { label: 'Contracts between components', file: 'docs/contracts.md' },
        { label: 'Accounts and keys', file: 'docs/accounts-and-keys.md' },
      ],
      why: {
        text: 'Only the people someone chose may read their activity. The servers must not be able to, even if they are broken into.',
        decision: '0001-servers-never-read-content',
      },
      children: [
        {
          id: 'encrypt',
          name: 'encrypt_batch_blob',
          short: 'Encrypts a batch with AES-256-GCM.',
          at: [0, 0],
          body: [
            'Puts a fresh random 12-byte nonce in front of the encrypted bytes. The key is never used for a second batch.',
          ],
          code: [
            { file: `${core}/crypto.rs`, find: 'pub fn encrypt_batch_blob' },
            { file: `${core}/crypto.rs`, find: 'pub fn generate_batch_key' },
          ],
          specs: ['BATCH-002'],
          tests: ['client/core/tests/properties.rs'],
        },
        {
          id: 'wrap',
          name: 'wrap_batch_key_for_recipient',
          short: 'Locks the batch key to one reader.',
          at: [1, 0],
          body: [
            "Uses HPKE with the reader's public key. A reader who has an X-Wing key, which is also safe against future quantum computers, gets that one. Everyone else gets X25519.",
          ],
          code: [{ file: `${core}/crypto.rs`, find: 'pub fn wrap_batch_key_for_recipient' }],
          specs: ['BATCH-005'],
          tests: ['client/core/tests/vectors.rs'],
        },
        {
          id: 'password',
          name: 'derive_password_auth',
          short: 'Turns a password into what the server is shown.',
          at: [0, 1],
          body: [
            'The server never sees the password. This derives a separate value from it, slowly and on purpose, and only that value is sent.',
          ],
          code: [{ file: `${core}/crypto.rs`, find: 'pub fn derive_password_auth' }],
          specs: ['CORE-008', 'API-015'],
        },
      ],
      edges: [
        { from: 'device/core/crypto/encrypt', to: 'device/core/crypto/wrap', label: 'batch key' },
      ],
    },
    {
      id: 'api-client',
      name: 'API client',
      short: 'The only code here that talks to the server.',
      at: [2, 2],
      body: [
        "Builds each HTTP request and turns every failure into one of the core's own errors. The rest of the core sees a trait, so tests can replace the whole server with a fake.",
      ],
      specs: ['CORE-007', 'CORE-026', 'CORE-028'],
      tests: ['client/core/tests/client_api.rs'],
      code: [{ file: `${core}/api.rs` }],
      children: [
        {
          id: 'transport',
          name: 'ApiTransport',
          short: 'Every call the core can make to the server.',
          at: [0, 0],
          body: [
            'The trait to read first. Its methods are the full list: register, settings, upload, sign out and report an issue.',
          ],
          code: [{ file: `${core}/api.rs`, find: 'pub trait ApiTransport' }],
          specs: ['CORE-007'],
          tests: ['client/core/tests/client_api.rs'],
        },
        {
          id: 'http',
          name: 'HttpApiClient',
          short: 'The real one, over HTTPS.',
          at: [1, 0],
          body: [
            'Implements the trait. Its upload_batch sends a form with two parts: the encrypted file, and the details the server may see.',
          ],
          code: [
            { file: `${core}/api.rs`, find: 'pub struct HttpApiClient' },
            { file: `${core}/api.rs`, find: 'impl ApiTransport for HttpApiClient' },
          ],
          specs: ['API-038'],
        },
        {
          id: 'server-address',
          name: 'normalize_server_address',
          short: 'Tidies a server address someone typed.',
          at: [0, 1],
          body: [
            'People can run their own server and point the app at it. This cleans up the address they type.',
          ],
          code: [{ file: `${core}/api.rs`, find: 'pub fn normalize_server_address' }],
          specs: ['CORE-028'],
        },
      ],
      edges: [
        {
          from: 'device/core/api-client/http',
          to: 'device/core/api-client/transport',
          label: 'implements',
        },
      ],
    },
    {
      id: 'state',
      name: 'Saved state',
      short: 'Keeps the queue and the schedule across restarts.',
      at: [2, 1],
      body: [
        'Everything the daemon must remember is one struct, saved to one encrypted file after each pass. If the file cannot be read, the daemon moves on in a safe way instead of getting stuck.',
      ],
      specs: ['CORE-016', 'CORE-034', 'CORE-017'],
      code: [{ file: `${core}/state.rs` }],
      children: [
        {
          id: 'daemon-state',
          name: 'DaemonState',
          short: 'The struct that holds everything.',
          at: [0, 0],
          body: ['One field for each module, so a glance at it shows what each one remembers.'],
          code: [{ file: `${core}/daemon.rs`, find: 'pub struct DaemonState' }],
          specs: ['CORE-016'],
        },
        {
          id: 'store',
          name: 'load_state and store_state',
          short: 'Read and write the file.',
          at: [1, 0],
          body: ['Read the state from disk and write it back, encrypted.'],
          code: [
            { file: `${core}/state.rs`, find: 'pub fn load_state' },
            { file: `${core}/state.rs`, find: 'pub fn store_state' },
          ],
          specs: ['CORE-016', 'CORE-034'],
        },
        {
          id: 'lock',
          name: 'lock_state',
          short: 'Lets one process at a time change it.',
          at: [1, 1],
          body: ['Takes a lock on the file for as long as the returned value lives.'],
          code: [{ file: `${core}/state.rs`, find: 'pub fn lock_state' }],
          specs: ['CORE-016'],
        },
      ],
      edges: [
        {
          from: 'device/core/state/daemon-state',
          to: 'device/core/state/store',
          label: 'saved by',
        },
      ],
    },
    {
      id: 'requests',
      name: 'Requests',
      short: 'Answers the app: status, sign in, stop, test screenshot.',
      at: [0, 0],
      body: [
        'The window a person sees asks the daemon for things with small JSON messages. On Linux and macOS they travel over a socket between two processes. On Windows, Android and iOS the app calls the core directly. The messages are the same everywhere.',
      ],
      specs: ['CORE-030', 'CORE-031', 'CORE-025'],
      tests: ['client/core/tests/client_api.rs'],
      code: [{ file: `${core}/request.rs` }, { file: `${core}/ipc.rs` }],
      children: [
        {
          id: 'handle',
          name: 'handle_json',
          short: 'One JSON request in, one JSON reply out.',
          at: [0, 0],
          body: [
            'The single way in for every platform. It reads the request, runs it and always answers, even when the request makes no sense.',
          ],
          code: [{ file: `${core}/request.rs`, find: 'pub fn handle_json' }],
          specs: ['CORE-030'],
        },
        {
          id: 'socket',
          name: 'spawn_server',
          short: 'The socket used on Linux and macOS.',
          at: [1, 0],
          body: ['Listens on a Unix socket and passes each line it reads to the request handler.'],
          code: [{ file: `${core}/ipc.rs`, find: 'pub fn spawn_server' }],
          specs: ['CORE-025'],
        },
      ],
      edges: [
        {
          from: 'device/core/requests/socket',
          to: 'device/core/requests/handle',
          label: 'each line',
        },
      ],
    },
    {
      id: 'auth',
      name: 'Sign-in',
      short: 'Registers the device, and forgets it on sign-out.',
      at: [2, 0],
      body: [
        'Signing in registers this device with the server and stores a token that belongs to the device. The password is used once and is not kept.',
      ],
      why: {
        text: 'A device that signs back in is still the same device. The gap stays visible, and the list is not cluttered with old copies of one computer.',
        decision: '0005-sign-back-in-as-the-same-device',
      },
      specs: ['CORE-008', 'CORE-009', 'CORE-035'],
      code: [{ file: `${core}/module/auth.rs` }],
      children: [
        {
          id: 'login',
          name: 'login',
          short: 'Registers the device and starts capturing.',
          at: [0, 0],
          body: [
            'Registers the device, sends anything the old session still had queued, and starts again from a clean state.',
          ],
          code: [{ file: `${core}/module/auth.rs`, find: 'pub fn login' }],
          specs: ['CORE-008', 'API-035'],
        },
        {
          id: 'logout',
          name: 'logout',
          short: 'Tells the server, then clears the state.',
          at: [1, 0],
          body: ['Clears the state even when the server cannot be reached.'],
          code: [{ file: `${core}/module/auth.rs`, find: 'pub fn logout' }],
          specs: ['CORE-009', 'API-037'],
        },
        {
          id: 'remembered',
          name: 'RememberedDevice',
          short: 'Lets the same device sign back in as itself.',
          at: [0, 1],
          body: [
            'Keeps the device id after a sign-out, so signing back in does not leave a list of old copies of one computer.',
          ],
          code: [{ file: `${core}/module/auth.rs`, find: 'pub struct RememberedDevice' }],
          specs: ['CORE-035'],
        },
      ],
    },
    {
      id: 'checks',
      name: 'Small checks',
      short: 'Heartbeat, failing captures, DNS filter, clock.',
      at: [3, 1],
      body: [
        'Four small jobs that keep the record honest. A daily heartbeat shows the device is alive. Repeated capture failures raise an event. The DNS filter check notices when a filter the person chose stops working. The clock follows the server, so changing the time on the computer does not hide anything.',
      ],
      specs: ['CORE-006', 'CORE-029', 'CORE-027'],
      tests: ['client/core/tests/dns_filter.rs', 'client/core/tests/clock.rs'],
      code: [
        { file: `${core}/module/heartbeat.rs` },
        { file: `${core}/module/capture_availability.rs` },
        { file: `${core}/module/dns_filter.rs` },
        { file: `${core}/clock.rs` },
      ],
      children: [
        {
          id: 'heartbeat',
          name: 'heartbeat::tick',
          short: 'Queues one event a day.',
          at: [0, 0],
          body: ['A heartbeat forces an upload, even while the screen is locked.'],
          code: [{ file: `${core}/module/heartbeat.rs`, find: 'pub fn tick' }],
          specs: ['CORE-006'],
        },
        {
          id: 'capture-failing',
          name: 'capture_availability::tick',
          short: 'Notices captures failing again and again.',
          at: [1, 0],
          body: [
            'Counts recent failures and queues one event when there are too many. The app then shows that captures are failing.',
          ],
          code: [{ file: `${core}/module/capture_availability.rs`, find: 'pub fn tick' }],
          specs: ['CORE-006'],
        },
        {
          id: 'dns',
          name: 'dns_filter::execute',
          short: 'Checks that the DNS filter still blocks.',
          at: [0, 1],
          body: [
            'Runs on its own thread, because a DNS lookup can hang and the loop must not wait for it.',
          ],
          code: [{ file: `${core}/module/dns_filter.rs`, find: 'pub fn execute' }],
          specs: ['CORE-029'],
          tests: ['client/core/tests/dns_filter.rs'],
        },
        {
          id: 'clock',
          name: 'DaemonClock',
          short: 'Keeps time by the server, not the wall clock.',
          at: [1, 1],
          body: [
            'Takes the time from server responses and counts on from there with a clock that setting the system time does not move.',
          ],
          code: [{ file: `${core}/clock.rs`, find: 'pub fn sync' }],
          specs: ['CORE-027'],
          tests: ['client/core/tests/clock.rs'],
        },
      ],
    },
  ],
  edges: [
    { from: 'device/core/requests', to: 'device/core/daemon', label: 'wakes' },
    { from: 'device/core/daemon', to: 'device/core/lifecycle', label: 'phase 1' },
    { from: 'device/core/daemon', to: 'device/core/screenshot', label: 'phase 2' },
    { from: 'device/core/daemon', to: 'device/core/state', label: 'saves' },
    { from: 'device/core/screenshot', to: 'device/core/upload', label: 'events' },
    { from: 'device/core/lifecycle', to: 'device/core/upload', label: 'events' },
    { from: 'device/core/checks', to: 'device/core/upload', label: 'events' },
    { from: 'device/core/upload', to: 'device/core/crypto', label: 'encrypts with' },
    { from: 'device/core/upload', to: 'device/core/api-client', label: 'sends with' },
  ],
};

export const MAP: Node[] = [
  {
    id: 'person',
    name: 'A person',
    short: 'Wants to be honest about what they do online.',
    at: [0, 0],
    kind: 'outside',
    deeper: 'device',
    body: [
      'Someone installs Virtue because they want help keeping a commitment. They choose who sees their activity, and they can stop at any time. Virtue does not block anything.',
      'It is built for willing adults. It is not parental control software, and it is not made to hold up against an expert who is trying to defeat it.',
    ],
    docs: [{ label: 'Goals and non-goals', file: 'docs/overview.md' }],
  },
  {
    id: 'device',
    name: 'Their device',
    short: 'Takes blurred screenshots and encrypts them.',
    at: [0, 1],
    body: [
      'A computer or phone running the Virtue app. It takes a screenshot at random times, rates it, blacks out the text, blurs it and encrypts it. All of that happens here, before anything is sent.',
    ],
    children: [
      {
        id: 'apps',
        name: 'Client apps',
        short: 'Linux, macOS, Windows, Android and iOS.',
        at: [0, 0],
        body: [
          'Each platform has its own app, written in what suits it: Rust on Linux, Swift on macOS and iOS, C# on Windows and Kotlin on Android. An app draws the window, asks for permissions and takes the raw screenshot. Then it hands over to the core.',
        ],
        specs: ['CLIENT-001', 'CLIENT-018'],
        code: [{ file: 'client/linux/src/main.rs' }],
        docs: [
          { label: 'Client spec', file: 'client/SPEC.md' },
          { label: 'Client README', file: 'client/README.md' },
        ],
        partial: true,
        children: [
          {
            id: 'hooks',
            name: 'Platform hooks',
            short: 'What an app must give the core.',
            at: [0, 0],
            body: [
              'A short list of functions each platform fills in: take a screenshot, say whether the screen is locked, and tell the time in a few ways. Supporting a new platform starts here.',
            ],
            specs: ['CLIENT-018'],
            code: [
              { file: 'client/core/src/platform.rs' },
              { file: 'client/linux/src/capture.rs' },
            ],
            children: [
              {
                id: 'take-screenshot',
                name: 'ScreenshotHooks',
                short: 'take_screenshot, and is the screen locked?',
                at: [0, 0],
                body: [
                  'The trait the core calls when it wants a screenshot. Each platform has its own implementation.',
                ],
                code: [
                  { file: 'client/core/src/platform.rs', find: 'pub trait ScreenshotHooks' },
                  {
                    file: 'client/linux/src/capture.rs',
                    find: 'impl ScreenshotHooks for LinuxPlatformHooks',
                  },
                ],
                specs: ['CORE-003'],
              },
              {
                id: 'lifecycle-hooks',
                name: 'LifecycleHooks',
                short: 'Clocks, sign-ins and sign-outs.',
                at: [1, 0],
                body: [
                  'The signals the tamper checks need. iOS has none of them, so it turns those checks off.',
                ],
                code: [{ file: 'client/core/src/platform.rs', find: 'pub trait LifecycleHooks' }],
                specs: ['CLIENT-018', 'CORE-002'],
              },
            ],
          },
          {
            id: 'text',
            name: 'Text recognition',
            short: 'Finds text on the screen, on the device.',
            at: [1, 0],
            body: [
              'A small Rust crate that gives every platform the same interface to its text recognition, so the core knows what to black out. Nothing is sent anywhere to do it.',
            ],
            specs: ['CLIENT-019'],
            code: [{ file: 'client/text-detection/src/lib.rs' }],
            children: [
              {
                id: 'detect',
                name: 'detect',
                short: 'Returns a box around each piece of text.',
                at: [0, 0],
                body: [
                  'There is one version for each platform, with the same name and the same result.',
                ],
                code: [
                  { file: 'client/text-detection/src/linux.rs', find: 'pub fn detect' },
                  { file: 'client/text-detection/src/apple.rs', find: 'pub fn detect' },
                  { file: 'client/text-detection/src/android.rs', find: 'pub fn detect' },
                ],
                specs: ['CLIENT-019'],
              },
            ],
          },
        ],
      },
      coreNode,
    ],
  },
  {
    id: 'server',
    name: "Virtue's servers",
    short: 'Pass encrypted activity along. Cannot read it.',
    at: [1, 1],
    body: [
      'The servers store encrypted files and hand them to the people who may read them. They never hold a key that opens one. They do see who sent a file, when, from which device, and how many high risk events it holds.',
    ],
    why: {
      text: "Someone's activity is private. The surest way to protect it is not to be able to read it.",
      decision: '0001-servers-never-read-content',
    },
    children: [
      {
        id: 'api',
        name: 'API',
        short: 'Accounts, devices, partners and batches.',
        at: [0, 0],
        body: [
          'One Cloudflare Worker. It does nearly all its work inside a request, and the rest in an hourly and a daily job.',
        ],
        specs: ['API-001', 'API-003', 'API-038'],
        code: [{ file: 'api/src/index.ts' }],
        docs: [
          { label: 'API architecture', file: 'api/architecture.md' },
          { label: 'API spec', file: 'api/SPEC.md' },
        ],
        partial: true,
        children: [
          {
            id: 'device-routes',
            name: 'Device routes',
            short: 'What a device may call.',
            at: [0, 0],
            body: ['Everything under /d takes a device token. The busiest is the batch upload.'],
            specs: ['API-034', 'API-038'],
            tests: ['api/test/batch-upload.test.ts'],
            code: [{ file: 'api/src/routes/device-only.ts' }],
            children: [
              {
                id: 'post-batch',
                name: 'POST /d/batch',
                short: 'Stores a file, a row, and sends alerts.',
                at: [0, 0],
                body: [
                  'Checks the device token and the form, writes the file to storage and the row to the database, sends any alert, and answers with fresh device settings.',
                ],
                code: [
                  { file: 'api/src/routes/device-only.ts', find: "'/batch'," },
                  { file: 'api/src/lib/batch-url.ts', find: 'export function batchObject' },
                  { file: 'api/src/lib/db.ts', find: 'export async function createBatch' },
                ],
                specs: ['API-038'],
                tests: ['api/test/batch-upload.test.ts', 'api/test/access-control.test.ts'],
              },
            ],
          },
          {
            id: 'alerts',
            name: 'Alerts',
            short: 'Emails partners about something urgent.',
            at: [0, 1],
            body: [
              'The device decides what is urgent, because only the device can see it. The server only passes on the title and details it is given.',
            ],
            code: [{ file: 'api/src/lib/tamper.ts' }],
            specs: ['API-038'],
            tests: ['api/test/notifications.test.ts'],
            children: [
              {
                id: 'notify',
                name: 'notifyPartnersAboutRiskLog',
                short: 'One email to each accepted partner.',
                at: [0, 0],
                body: ['Looks up the partners who accepted, and sends each one an email.'],
                code: [
                  {
                    file: 'api/src/lib/tamper.ts',
                    find: 'export async function notifyPartnersAboutRiskLog',
                  },
                ],
                specs: ['API-038'],
                tests: ['api/test/notifications.test.ts'],
              },
            ],
          },
          {
            id: 'data-route',
            name: 'Reading activity',
            short: 'Lists the batches someone may see.',
            at: [1, 0],
            body: [
              'Takes a web session. It answers with the batches of everyone who shares with this person, and only their own wrapped key for each.',
            ],
            specs: ['API-032', 'API-033'],
            tests: ['api/test/data.test.ts'],
            code: [{ file: 'api/src/routes/data.ts' }],
            children: [
              {
                id: 'get-data',
                name: 'GET /data',
                short: 'New batches since a time.',
                at: [0, 0],
                body: [
                  'A batch with no wrapped key for the person asking is left out, so nobody is sent a file they cannot open.',
                ],
                code: [
                  { file: 'api/src/routes/data.ts', find: "data.get('/'" },
                  { file: 'api/src/lib/access-keys.ts', find: 'export function wrappedKeyForUser' },
                  { file: 'api/src/lib/db.ts', find: 'export async function listVisibleOwnerIds' },
                ],
                specs: ['API-033'],
                tests: ['api/test/data.test.ts', 'api/test/access-control.test.ts'],
              },
            ],
          },
        ],
      },
      {
        id: 'd1',
        name: 'Database',
        short: 'Accounts, partners, and a row for each batch.',
        at: [1, 0],
        kind: 'store',
        body: [
          'Cloudflare D1, which is SQLite. It holds accounts, devices and partners, and one row for each batch with its times, its counts and its wrapped keys. Private keys are here too, but encrypted with a key that comes from the password.',
        ],
        code: [{ file: 'api/src/lib/db.ts' }],
        docs: [{ label: 'What the API stores', file: 'api/architecture.md' }],
      },
      {
        id: 'r2',
        name: 'File storage',
        short: 'The encrypted batches, kept 30 days.',
        at: [1, 1],
        kind: 'store',
        body: [
          'Cloudflare R2. It holds the encrypted files and nothing else, and deletes each one after 30 days.',
        ],
        code: [{ file: 'api/src/lib/r2.ts' }, { file: 'api/src/lib/batch-url.ts' }],
        specs: ['API-040'],
      },
      {
        id: 'email',
        name: 'Email',
        short: 'Alerts, summaries and invites.',
        at: [0, 1],
        kind: 'outside',
        body: [
          'Sent through Amazon SES. Partners get alerts right away and a daily or weekly summary, built from counts, because the server cannot see the activity itself.',
        ],
        code: [{ file: 'api/src/lib/email.ts' }, { file: 'api/src/lib/scheduler.ts' }],
        specs: ['API-057', 'API-056', 'API-067'],
      },
      {
        id: 'landing',
        name: 'Website',
        short: 'The public site, help and downloads.',
        at: [0, 2],
        body: [
          'An Astro site at virtueinitiative.org. It is separate from the web app and has no accounts.',
        ],
        code: [{ file: 'landing/astro.config.mjs' }],
        docs: [
          { label: 'Website README', file: 'landing/README.md' },
          { label: 'Website spec', file: 'landing/SPEC.md' },
        ],
        specs: ['LAND-001'],
      },
      {
        id: 'donate',
        name: 'Donations',
        short: 'Payments, kept apart from accounts.',
        at: [1, 2],
        body: [
          'A second small Worker with its own database. It never touches accounts or activity. The API shares only its newsletter list.',
        ],
        code: [{ file: 'api-donate/src/index.ts' }],
        docs: [{ label: 'Donations spec', file: 'api-donate/SPEC.md' }],
      },
    ],
  },
  {
    id: 'partner',
    name: 'A partner',
    short: 'Opens the activity in their browser.',
    at: [2, 1],
    body: [
      'Someone the person trusts, such as a friend or a spouse. Their browser downloads the encrypted files and opens them with a key that only they have. The person being monitored can see their own activity in the same way.',
    ],
    children: [
      {
        id: 'web',
        name: 'Web app',
        short: 'Decrypts activity and shows it.',
        at: [0, 0],
        body: [
          'A Preact app at app.virtueinitiative.org. People manage their devices and partners here, and partners read activity here. Decryption happens in the browser, once for each batch, and the result is kept in a small local database.',
        ],
        specs: ['WEB-001', 'WEB-016', 'WEB-013'],
        code: [{ file: 'web/src/index.tsx' }],
        docs: [
          { label: 'Web app architecture', file: 'web/architecture.md' },
          { label: 'Web app spec', file: 'web/SPEC.md' },
        ],
        partial: true,
        children: [
          {
            id: 'cache',
            name: 'Log cache',
            short: 'Downloads new batches and keeps the results.',
            at: [0, 0],
            body: [
              'A worker that owns a SQLite database inside the browser. It answers from what it has, fetches what is new, and decrypts 24 batches at a time. One open tab owns the database and the others ask it.',
            ],
            specs: ['WEB-013', 'WEB-014', 'WEB-018'],
            tests: ['web/src/utils/cache/decryption.test.ts', 'web/src/utils/cache/client.test.ts'],
            code: [
              { file: 'web/src/utils/cache/worker.ts' },
              { file: 'web/src/utils/cache/client.ts' },
            ],
            children: [
              {
                id: 'fetch-decrypt',
                name: 'fetchAndDecrypt',
                short: 'One full sync, newest batches first.',
                at: [0, 0],
                body: [
                  'Fetches the new rows, decrypts whatever is not decrypted yet and sends results to the page as they come. A batch that cannot be decrypted is marked and not tried again. A network failure is tried again next time.',
                ],
                code: [
                  {
                    file: 'web/src/utils/cache/worker.ts',
                    find: 'async function fetchAndDecrypt(',
                  },
                ],
                specs: ['WEB-013', 'WEB-018'],
                tests: ['web/src/utils/cache/decryption.test.ts'],
              },
            ],
          },
          {
            id: 'decrypt',
            name: 'Decryption',
            short: 'Opens a batch: the other half of the core.',
            at: [1, 0],
            body: [
              'Undoes each step the core did, in reverse. The two are written separately in Rust and TypeScript, and shared test vectors keep them in step.',
            ],
            specs: ['WEB-016', 'BATCH-002', 'BATCH-005', 'BATCH-008'],
            tests: ['web/src/utils/api/crypto.test.ts'],
            code: [
              { file: 'web/src/utils/api/crypto.ts' },
              { file: 'web/src/utils/api/batch-materializer.ts' },
            ],
            docs: [{ label: 'Contracts between components', file: 'docs/contracts.md' }],
            children: [
              {
                id: 'unwrap',
                name: 'unwrapBatchKey',
                short: 'Opens the batch key with the private key.',
                at: [0, 0],
                body: [
                  'Tells the kind of key from its length, and opens it with the matching private key.',
                ],
                code: [
                  {
                    file: 'web/src/utils/api/crypto.ts',
                    find: 'export async function unwrapBatchKey',
                  },
                ],
                specs: ['BATCH-005'],
                tests: ['web/src/utils/api/crypto.test.ts'],
              },
              {
                id: 'flatten',
                name: 'decryptAndFlattenBatch',
                short: 'Downloads, decrypts, unpacks, lists events.',
                at: [1, 0],
                body: ['Turns one encrypted file into a list of events that the pages can show.'],
                code: [
                  {
                    file: 'web/src/utils/api/batch-materializer.ts',
                    find: 'export async function decryptAndFlattenBatch',
                  },
                ],
                specs: ['BATCH-002', 'BATCH-003', 'WEB-016'],
                tests: ['web/src/utils/cache/decryption.test.ts'],
              },
            ],
            edges: [
              {
                from: 'partner/web/decrypt/flatten',
                to: 'partner/web/decrypt/unwrap',
                label: 'needs the key',
              },
            ],
          },
          {
            id: 'logs',
            name: 'Logs page',
            short: 'Shows the screenshots and events.',
            at: [2, 0],
            body: [
              'A gallery and a list of everything recorded, with filters for the person, the device, the day and the kind of event.',
            ],
            specs: ['WEB-038', 'WEB-042', 'WEB-043'],
            tests: ['web/src/pages/Logs/logs.test.tsx'],
            code: [{ file: 'web/src/pages/Logs/index.tsx' }],
            children: [
              {
                id: 'gallery',
                name: 'LogsGallery',
                short: 'The screenshots, in rows.',
                at: [0, 0],
                body: [
                  'Each image is read from the local database only when it is about to be shown.',
                ],
                code: [
                  {
                    file: 'web/src/pages/Logs/LogsGallery.tsx',
                    find: 'export function LogsGallery',
                  },
                  { file: 'web/src/pages/Logs/shared.tsx', find: 'export function EventImage' },
                ],
                specs: ['WEB-042'],
                tests: ['web/src/pages/Logs/logs.test.tsx'],
              },
            ],
          },
        ],
        edges: [
          { from: 'partner/web/cache', to: 'partner/web/decrypt', label: 'each batch' },
          { from: 'partner/web/cache', to: 'partner/web/logs', label: 'events' },
        ],
      },
    ],
  },
];

/** Arrows between the level 1 boxes. */
export const IDEA_EDGES: Edge[] = [
  { from: 'person', to: 'device', label: 'chooses to install' },
  { from: 'device', to: 'server', label: 'encrypted activity' },
  { from: 'server', to: 'partner', label: 'the same, still encrypted' },
];

/** Arrows between the level 2 boxes, which all show at once. */
export const PART_EDGES: Edge[] = [
  { from: 'device/apps', to: 'device/core', label: 'raw screenshot' },
  { from: 'device/core', to: 'server/api', label: 'encrypted batch' },
  { from: 'server/api', to: 'server/d1', label: 'details' },
  { from: 'server/api', to: 'server/r2', label: 'file' },
  { from: 'server/api', to: 'server/email', label: 'alerts' },
  { from: 'server/r2', to: 'partner/web', label: 'encrypted batch' },
];
