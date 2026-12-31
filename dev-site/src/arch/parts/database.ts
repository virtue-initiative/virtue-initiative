// The API's D1 database: the tables as their migrations create them, and the queries.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/d1';
const dir = 'api/src/schema/migrations';
const db = 'api/src/lib/db.ts';
const first = `${dir}/0001_schema.sql`;

const accounts = node(
  'accounts',
  'Account tables',
  'People, sessions and email links.',
  [0, 0],
  'A migration is a file that changes the database. The first one creates most tables, and later ones add columns. So the statements shown here are each table’s first shape.',
  [first],
  {
    children: [
      node(
        'users',
        'users',
        'One row for each account.',
        [0, 0],
        'The email, a hash of the login key and the two keys. The private key is stored encrypted with a key that comes from the password.',
        [[first, 'CREATE TABLE users (']],
        { specs: ['API-008'] },
      ),
      node(
        'sessions',
        'Sessions',
        'Who is signed in.',
        [1, 0],
        'People and devices have separate session tables. Each row holds a hash of a token and when it expires.',
        [
          [first, 'CREATE TABLE user_sessions ('],
          [first, 'CREATE TABLE device_sessions ('],
        ],
        { specs: ['API-003'] },
      ),
      node(
        'tokens',
        'email_tokens',
        'Links sent by email.',
        [2, 0],
        'One row for each link, such as to confirm an address or reset a password.',
        [[first, 'CREATE TABLE email_tokens (']],
      ),
      node(
        'locked',
        'locked_passwords',
        'Encrypted passwords.',
        [3, 0],
        'The encrypted value and when it was first opened.',
        [[`${dir}/0014_locked_passwords.sql`, 'CREATE TABLE locked_passwords (']],
        { specs: ['API-043'] },
      ),
    ],
    edges: arrows(`${P}/accounts`, [['sessions', 'users', 'belong to']]),
  },
);

const activity = node(
  'activity',
  'Activity tables',
  'Devices, partners and batches.',
  [1, 0],
  'These hold who has which devices, who shares with whom, and one row for each uploaded batch.',
  [first, `${dir}/0020_batches_slim_rows.sql`],
  {
    children: [
      node(
        'devices',
        'devices',
        'One row for each signed in device.',
        [0, 0],
        'Which user it belongs to and what it is called.',
        [[first, 'CREATE TABLE devices (']],
        { specs: ['API-028'] },
      ),
      node(
        'batches',
        'batches',
        'One row for each uploaded file.',
        [1, 0],
        'Times, counts of risky events and the wrapped keys. The activity itself is in file storage, encrypted. This is the current shape of the table, which the migration builds as batches_new and then renames.',
        [[`${dir}/0020_batches_slim_rows.sql`, 'CREATE TABLE batches_new (']],
        { specs: ['API-038'] },
      ),
      node(
        'partners',
        'partners',
        'Who shares with whom.',
        [0, 1],
        'One row for each partnership, with the person sharing, the person watching and whether they accepted.',
        [[first, 'CREATE TABLE partners (']],
        { specs: ['API-022'] },
      ),
    ],
    edges: arrows(`${P}/activity`, [['batches', 'devices', 'sent by']]),
  },
);

const running = node(
  'running',
  'Other tables',
  'Flags, announcements and bounces.',
  [0, 1],
  'Tables that help run the service.',
  [`${dir}/0022_feature_flags.sql`],
  {
    children: [
      node(
        'flags',
        'feature_flags',
        'Switches for new features.',
        [0, 0],
        'Each flag and the share of users who get it.',
        [[`${dir}/0022_feature_flags.sql`, 'CREATE TABLE feature_flags (']],
        { specs: ['API-061'] },
      ),
      node(
        'announcements',
        'announcements',
        'Messages the apps show.',
        [1, 0],
        'Messages an admin wrote for the apps to show.',
        [[`${dir}/0023_announcements.sql`, 'CREATE TABLE announcements (']],
        { specs: ['API-068'] },
      ),
      node(
        'bounces',
        'email_bounces',
        'Addresses that cannot get email.',
        [2, 0],
        'Recorded when the email service reports that a message could not be delivered.',
        [[`${dir}/0016_email_bounces.sql`, 'CREATE TABLE email_bounces (']],
        { specs: ['API-056'] },
      ),
    ],
  },
);

const queries = node(
  'queries',
  'Queries',
  'Most reads and writes, in one file.',
  [1, 1],
  'Routes do not write SQL themselves. They call functions in the library folder, mostly in db.ts. User and device IDs are stored as 16 bytes, so these functions convert them.',
  [db],
  {
    children: [
      node(
        'visible',
        'listVisibleOwnerIds',
        'Whose activity may this person see?',
        [0, 0],
        'The person themselves and everyone who shares with them.',
        [[db, 'export async function listVisibleOwnerIds']],
      ),
      node(
        'list-batches',
        'listBatches',
        'The batches of those people.',
        [1, 0],
        'Reads batch rows for the reading route.',
        [[db, 'export async function listBatches(']],
        { specs: ['API-033'] },
      ),
      node(
        'create-batch',
        'createBatch',
        'Records an upload.',
        [1, 1],
        'Adds the row for a new batch.',
        [[db, 'export async function createBatch']],
        { specs: ['API-038'] },
      ),
      node(
        'recipients',
        'Key recipients',
        'Who a device must encrypt for.',
        [0, 1],
        'Lists the public keys of the owner and the accepted partners.',
        [[db, 'export async function listBatchAccessRecipientsForOwner']],
        { specs: ['API-036'] },
      ),
    ],
    edges: arrows(`${P}/queries`, [['visible', 'list-batches', 'owners']]),
  },
);

export const databaseNode: Node = node(
  'd1',
  'Database',
  'Accounts, partners and a row for each batch.',
  [1, 0],
  'Cloudflare D1, which is SQLite. It holds accounts, devices and partners, and one row for each batch with its times, its counts and its wrapped keys. Private keys are here too, but encrypted with a key that comes from the password.',
  [db],
  {
    kind: 'store',
    docs: [{ label: 'What the API stores', file: 'api/architecture.md' }],
    children: [accounts, activity, running, queries],
    edges: arrows(P, [['queries', 'activity', 'reads and writes']]),
  },
);
