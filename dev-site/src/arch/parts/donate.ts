// The donations Worker, api-donate/.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/donate';
const d = 'api-donate/src';
const db = `${d}/lib/db.ts`;
const sql = `${d}/schema/migrations`;
const newsletter = 'api/src/lib/newsletter.ts';
const test = 'api-donate/test';

const payments = node(
  'payments',
  'Payments',
  'Sends the donor to Stripe and listens back.',
  [0, 0],
  'Stripe, a payment company, handles the card. This Worker starts a payment and then waits for Stripe to report what happened.',
  [`${d}/routes/checkout.ts`, `${d}/routes/webhook.ts`],
  {
    specs: ['DONATE-006', 'DONATE-012'],
    tests: [`${test}/checkout.test.ts`, `${test}/webhook.test.ts`],
    children: [
      node(
        'checkout',
        'POST /checkout',
        'Creates the payment page.',
        [0, 0],
        'Checks the amount and asks Stripe for a payment page, either for one gift or a monthly one.',
        [[`${d}/routes/checkout.ts`, "checkout.post('/checkout',"]],
        { specs: ['DONATE-006'], tests: [`${test}/checkout.test.ts`] },
      ),
      node(
        'webhook',
        'POST /webhook',
        'Hears what Stripe did.',
        [1, 0],
        'A webhook is a call another service makes to report an event. It checks Stripe’s signature, ignores an event it has already handled, and records the result.',
        [[`${d}/routes/webhook.ts`, "webhook.post('/webhook',"]],
        { specs: ['DONATE-012', 'DONATE-013'], tests: [`${test}/webhook.test.ts`] },
      ),
      node(
        'record',
        'recordDonation',
        'Saves the donation.',
        [2, 0],
        'Adds a row, or updates it if the same payment page is reported again.',
        [[db, 'export async function recordDonation(']],
        { specs: ['DONATE-014'] },
      ),
    ],
    edges: arrows(`${P}/payments`, [
      ['checkout', 'webhook', 'Stripe calls'],
      ['webhook', 'record', 'paid'],
    ]),
  },
);

const goals = node(
  'goals',
  'Goals',
  'What donations are working towards.',
  [1, 0],
  'The website shows each active goal and how much has been raised. The amounts are updated by hand.',
  [`${d}/routes/goals.ts`],
  {
    specs: ['DONATE-010'],
    tests: [`${test}/goals.test.ts`],
    children: [
      node(
        'get-goals',
        'GET /goals',
        'Lists the active goals.',
        [0, 0],
        'Reads them from the database and returns them.',
        [
          [`${d}/routes/goals.ts`, "goals.get('/goals',"],
          [db, 'export async function getActiveGoals('],
        ],
        { specs: ['DONATE-010'], tests: [`${test}/goals.test.ts`] },
      ),
    ],
  },
);

const tables = node(
  'tables',
  'Its database',
  'Donations, goals and the newsletter list.',
  [0, 1],
  'A database of its own, kept apart from accounts and activity.',
  [`${sql}/0001_schema.sql`],
  {
    kind: 'store',
    specs: ['DONATE-017', 'DONATE-018'],
    children: [
      node(
        'donations',
        'donations',
        'One row for each gift.',
        [0, 0],
        'The amount, whether it repeats and its state.',
        [[`${sql}/0001_schema.sql`, 'CREATE TABLE donations (']],
        { specs: ['DONATE-017'] },
      ),
      node(
        'goals',
        'goals',
        'One row for each goal.',
        [1, 0],
        'A target amount and how much has been raised.',
        [[`${sql}/0002_goals.sql`, 'CREATE TABLE goals (']],
        { specs: ['DONATE-017'] },
      ),
      node(
        'signups',
        'newsletter_signups',
        'Who wants the newsletter.',
        [2, 0],
        'The main API writes this table. A script in the donations folder reads it to send the newsletter.',
        [[`${sql}/0003_newsletter_signups.sql`, 'CREATE TABLE newsletter_signups (']],
        { specs: ['DONATE-018'] },
      ),
    ],
  },
);

const list = node(
  'newsletter',
  'Newsletter list',
  'Written by the main API.',
  [1, 1],
  'The main API handles newsletter signup and keeps the list in this database. It is the one thing the two Workers share.',
  [newsletter, 'api/src/routes/newsletter.ts'],
  {
    specs: ['API-058', 'API-059', 'API-060'],
    tests: ['api/test/newsletter.test.ts'],
    children: [
      node(
        'claim',
        'claimNewsletterConfirmation',
        'Starts a signup.',
        [0, 0],
        'Decides whether to send a confirmation email, at most once an hour for an address.',
        [[newsletter, 'export async function claimNewsletterConfirmation(']],
        { specs: ['API-058'] },
      ),
      node(
        'confirm',
        'confirmNewsletterSignup',
        'The emailed link was used.',
        [1, 0],
        'Marks the signup as confirmed.',
        [[newsletter, 'export async function confirmNewsletterSignup(']],
        { specs: ['API-059'] },
      ),
      node(
        'unsubscribe',
        'unsubscribeNewsletterToken',
        'Leaves the list.',
        [2, 0],
        'Used by the unsubscribe link in each newsletter.',
        [[newsletter, 'export async function unsubscribeNewsletterToken(']],
        { specs: ['API-060'] },
      ),
    ],
    edges: arrows(`${P}/newsletter`, [['claim', 'confirm', 'email link']]),
  },
);

export const donateNode: Node = node(
  'donate',
  'Donations',
  'Payments, kept apart from accounts.',
  [1, 2],
  'A second small Worker with its own database. It never touches accounts or activity. The API shares only its newsletter list.',
  [`${d}/index.ts`],
  {
    specs: ['DONATE-001'],
    docs: [{ label: 'Donations spec', file: 'api-donate/SPEC.md' }],
    children: [payments, goals, tables, list],
    edges: arrows(P, [
      ['payments', 'tables', 'donations'],
      ['goals', 'tables', 'reads'],
      ['newsletter', 'tables', 'signups'],
    ]),
  },
);
