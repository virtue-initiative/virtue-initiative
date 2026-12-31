// The public website, landing/.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/landing';
const l = 'landing';
const gate = `${l}/src/lib/release-gate.ts`;
const fetcher = `${l}/scripts/fetch-release-data.mjs`;

const pages = node(
  'pages',
  'Pages and forms',
  'Downloads, donations and the newsletter.',
  [0, 0],
  'Astro builds the pages into plain files ahead of time. The few parts that need a server send their request to the API or to the donations Worker.',
  [`${l}/src/pages/index.astro`],
  {
    specs: ['LAND-001', 'LAND-009'],
    children: [
      node(
        'download',
        'Download page',
        'Links to the newest apps.',
        [0, 0],
        'Reads the release list saved at build time and links to the file for each platform.',
        [`${l}/src/pages/download.astro`],
      ),
      node(
        'donate-form',
        'DonateForm',
        'Starts a donation.',
        [1, 0],
        'Asks the donations Worker for a payment page run by Stripe, a payment company.',
        [`${l}/src/components/DonateForm.tsx`],
      ),
      node(
        'newsletter',
        'NewsletterForm',
        'Signs up for the newsletter.',
        [0, 1],
        'An ordinary web form that posts to the API.',
        [`${l}/src/components/NewsletterForm.astro`],
      ),
    ],
  },
);

const releases = node(
  'releases',
  'Release data',
  'Which versions exist, read at build time.',
  [1, 0],
  'The apps are published as releases on GitHub. The website build reads that list and saves it in a file the pages use.',
  [fetcher],
  {
    children: [
      node(
        'prepare',
        'prepare-release-data',
        'Fetch, reuse or stub the list.',
        [0, 0],
        'A real deployment waits for a fresh list. A local build uses the saved file, or writes an empty one.',
        [[`${l}/scripts/prepare-release-data.mjs`, 'async function main(']],
      ),
      node(
        'sync',
        'syncReleaseData',
        'Waits for every app to be uploaded.',
        [1, 0],
        'Asks GitHub until the release has a file for each platform, for up to 45 minutes. A prerelease does not wait for the iOS file.',
        [[fetcher, 'export async function syncReleaseData(']],
      ),
    ],
    edges: arrows(`${P}/releases`, [['prepare', 'sync', 'on deploy']]),
  },
);

const gating = node(
  'gating',
  'Holding pages back',
  'Hides news until the release ships.',
  [1, 1],
  'The site goes live before the apps do. Text about a new feature is marked with its version and left out of the public site until that version is the stable release.',
  [gate],
  {
    specs: ['LAND-015'],
    children: [
      node(
        'gate-for',
        'gateFor',
        'Public build or preview?',
        [0, 0],
        'Staging and local builds show everything. The public build shows only what the stable release has.',
        [[gate, 'export function gateFor(']],
        { specs: ['LAND-015'] },
      ),
      node(
        'released',
        'isReleased',
        'Has this version shipped?',
        [1, 0],
        'Compares version numbers as numbers, so 0.1.10 comes after 0.1.9.',
        [[gate, 'export function isReleased(']],
        { specs: ['LAND-015'] },
      ),
      node(
        'directives',
        'remarkReleaseDirectives',
        'Removes held text from a page.',
        [2, 0],
        'Handles the release and until blocks inside help pages and posts.',
        [[`${l}/src/lib/release-directives.ts`, 'export function remarkReleaseDirectives(']],
        { specs: ['LAND-015'] },
      ),
      node(
        'links',
        'checkReleaseLinks',
        'No links to hidden pages.',
        [1, 1],
        'Fails the public build if a visible page links to one that is held back.',
        [[`${l}/src/lib/release-pages.ts`, 'export function checkReleaseLinks(']],
        { specs: ['LAND-015'] },
      ),
    ],
    edges: arrows(`${P}/gating`, [
      ['gate-for', 'released', 'gate'],
      ['released', 'directives', 'yes or no'],
    ]),
  },
);

const content = node(
  'content',
  'Help, blog and roadmap',
  'The writing on the site.',
  [0, 1],
  'Help pages and blog posts are Markdown files. The roadmap is one YAML file, a simple text format for lists.',
  [`${l}/src/content.config.ts`, `${l}/src/content/roadmap.yaml`],
  {
    specs: ['LAND-002', 'LAND-005'],
    children: [
      node(
        'collections',
        'Content collections',
        'What each kind of file must contain.',
        [0, 0],
        'Declares the blog and roadmap collections and the fields each entry has.',
        [`${l}/src/content.config.ts`],
        { specs: ['LAND-005'] },
      ),
      node(
        'help',
        'Help pages',
        'Guides for people using Virtue.',
        [1, 0],
        'One page is built from each help file.',
        ['landing/src/pages/help/[...slug].astro', `${l}/src/help/navigation.ts`],
      ),
    ],
  },
);

export const landingNode: Node = node(
  'landing',
  'Website',
  'The public site, help and downloads.',
  [0, 2],
  'An Astro site at virtueinitiative.org. It is separate from the web app and has no accounts.',
  [`${l}/astro.config.mjs`],
  {
    specs: ['LAND-001'],
    docs: [
      { label: 'Website README', file: 'landing/README.md' },
      { label: 'Website spec', file: 'landing/SPEC.md' },
    ],
    children: [pages, releases, content, gating],
    edges: arrows(P, [
      ['releases', 'pages', 'file list'],
      ['releases', 'gating', 'stable version'],
      ['gating', 'content', 'filters'],
    ]),
  },
);
