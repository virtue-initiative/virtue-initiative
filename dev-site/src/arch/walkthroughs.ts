import type { Walkthrough } from './types';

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
];
