// Everything about email: sending, templates, summaries and bounces.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/email';
const lib = 'api/src/lib';
const send = `${lib}/email.ts`;
const templates = `${lib}/email/templates.ts`;
const scheduler = `${lib}/scheduler.ts`;
const hooks = 'api/src/routes/email-webhooks.ts';

const sending = node(
  'send',
  'Sending',
  'One function sends every email.',
  [1, 0],
  'All email goes through Amazon SES, a sending service. In development it can be printed to the log instead.',
  [send],
  {
    specs: ['API-067'],
    children: [
      node(
        'send-email',
        'sendEmail',
        'Checks the address, then sends.',
        [0, 0],
        'Skips addresses that have bounced for good. It also skips unconfirmed ones, except for messages such as confirmations and invites.',
        [[send, 'export async function sendEmail(']],
        { specs: ['API-056', 'API-067'] },
      ),
    ],
  },
);

const writing = node(
  'templates',
  'Templates',
  'What the emails look like.',
  [0, 0],
  'Each kind of email has a function that returns its text and HTML.',
  [templates],
  {
    children: [
      node(
        'digest',
        'Partner summary',
        'The daily or weekly email.',
        [0, 0],
        'Built from counts, because the server cannot see the activity.',
        [[templates, 'export function renderPartnerDigestTemplate(']],
        { specs: ['API-057'] },
      ),
      node(
        'invite',
        'Partner invite',
        'Asks someone to be a partner.',
        [1, 0],
        'Holds the link that accepts the invite.',
        [[templates, 'export function renderPartnerInviteTemplate(']],
        { specs: ['API-023'] },
      ),
    ],
  },
);

const digests = node(
  'digests',
  'Summaries',
  'The daily and weekly email to partners.',
  [0, 1],
  'Each hour a job looks for partners whose local time has just reached 6 in the morning.',
  [scheduler, `${lib}/digest-schedule.ts`],
  {
    specs: ['API-057'],
    tests: ['api/test/scheduler.test.ts', 'api/test/digest-schedule.test.ts'],
    children: [
      node(
        'window',
        'getDigestWindowForRun',
        'Which days, if any, are due now?',
        [0, 0],
        'A daily summary covers the previous local day. A weekly one is sent on Monday and covers Monday to Sunday.',
        [[`${lib}/digest-schedule.ts`, 'export function getDigestWindowForRun(']],
        { specs: ['API-057'], tests: ['api/test/digest-schedule.test.ts'] },
      ),
      node(
        'activity',
        'loadDigestActivity',
        'Counts what happened.',
        [1, 0],
        'Reads counts for each device from the batch rows.',
        [[scheduler, 'async function loadDigestActivity(']],
        { specs: ['API-057'] },
      ),
      node(
        'send-digest',
        'sendDigest',
        'Writes and sends one summary.',
        [2, 0],
        'Fills in the template and sends it.',
        [[scheduler, 'async function sendDigest(']],
        { specs: ['API-057'], tests: ['api/test/scheduler.test.ts'] },
      ),
    ],
    edges: arrows(`${P}/digests`, [
      ['window', 'activity', 'if due'],
      ['activity', 'send-digest', 'counts'],
    ]),
  },
);

const bounces = node(
  'bounces',
  'Bounces',
  'Learns which addresses do not work.',
  [1, 1],
  'A bounce is a message that could not be delivered. Amazon reports bounces and complaints back to the API.',
  [hooks],
  {
    specs: ['API-041', 'API-056'],
    tests: ['api/test/email-webhooks.test.ts'],
    children: [
      node(
        'webhook',
        'POST /email/sns',
        'Receives the report.',
        [1, 0],
        'Records the bounce so later email to that address is skipped, and removes it from the newsletter.',
        [[hooks, "emailWebhooks.post('/email/sns'"]],
        { specs: ['API-041', 'API-056'], tests: ['api/test/email-webhooks.test.ts'] },
      ),
      node(
        'verify',
        'verifySnsSignature',
        'Did Amazon really send this?',
        [0, 0],
        'Checks the signature on the report before it is believed.',
        [[`${lib}/sns.ts`, 'export async function verifySnsSignature(']],
        { specs: ['API-041'] },
      ),
    ],
    edges: arrows(`${P}/bounces`, [['verify', 'webhook', 'checks']]),
  },
);

export const emailNode: Node = node(
  'email',
  'Email',
  'Alerts, summaries and invites.',
  [0, 1],
  'Sent through Amazon SES. Partners get alerts right away and a daily or weekly summary, built from counts, because the server cannot see the activity itself.',
  [send, scheduler],
  {
    kind: 'outside',
    specs: ['API-057', 'API-056', 'API-067'],
    children: [writing, sending, digests, bounces],
    edges: arrows(P, [
      ['templates', 'send', 'text'],
      ['digests', 'send', 'summaries'],
      ['bounces', 'send', 'skip list'],
    ]),
  },
);
