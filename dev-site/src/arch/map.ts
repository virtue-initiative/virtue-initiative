// The map of the system, level by level. This file holds the level 1 boxes; each part under them
// is in parts/.
import { apiNode } from './parts/api';
import { appsNode } from './parts/apps';
import { coreNode } from './parts/core';
import { databaseNode } from './parts/database';
import { donateNode } from './parts/donate';
import { emailNode } from './parts/email';
import { landingNode } from './parts/landing';
import { storageNode } from './parts/storage';
import { webNode } from './parts/web';
import type { Edge, Node } from './types';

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
    children: [appsNode, coreNode],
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
    children: [apiNode, databaseNode, storageNode, emailNode, landingNode, donateNode],
  },
  {
    id: 'partner',
    name: 'A partner',
    short: 'Opens the activity in their browser.',
    at: [2, 1],
    body: [
      'Someone the person trusts, such as a friend or a spouse. Their browser downloads the encrypted files and opens them with a key that only they have. The person being monitored can see their own activity in the same way.',
    ],
    children: [webNode],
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
  { from: 'partner/web', to: 'server/api', label: 'requests' },
  { from: 'server/api', to: 'server/donate', label: 'newsletter list' },
  { from: 'server/landing', to: 'server/donate', label: 'gifts' },
  { from: 'server/landing', to: 'server/api', label: 'forms' },
];
