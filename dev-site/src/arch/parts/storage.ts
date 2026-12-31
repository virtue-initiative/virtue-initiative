// The R2 bucket that holds the encrypted batches.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'server/r2';
const r2 = 'api/src/lib/r2.ts';
const url = 'api/src/lib/batch-url.ts';

export const storageNode: Node = node(
  'r2',
  'File storage',
  'The encrypted batches, kept 30 days.',
  [1, 1],
  'Cloudflare R2. It holds the encrypted files and nothing else, and deletes each one after 30 days.',
  [r2, url],
  {
    kind: 'store',
    specs: ['API-040'],
    children: [
      node(
        'names',
        'File names',
        'Where each batch file goes.',
        [0, 0],
        'Each file sits under its owner’s ID and is named by the batch ID.',
        [url],
        {
          children: [
            node(
              'batch-object',
              'batchObject',
              'The name and address of a batch.',
              [0, 0],
              'Builds the storage name and the download address from the two IDs.',
              [[url, 'export function batchObject']],
            ),
          ],
        },
      ),
      node(
        'objects',
        'Reading and writing',
        'Put a file, delete a file.',
        [1, 0],
        'Readers download a file straight from storage by its address. A file never changes, so it can be cached for a long time.',
        [r2],
        {
          children: [
            node(
              'put',
              'putObject',
              'Stores an uploaded file.',
              [0, 0],
              'Writes the file and tells caches that it will never change.',
              [[r2, 'export async function putObject(']],
              { specs: ['API-038'] },
            ),
            node(
              'delete',
              'deleteObject',
              'Removes a file early.',
              [1, 0],
              'Used when a device is removed, or vanishes while it uploads.',
              [[r2, 'export async function deleteObject(']],
              { specs: ['API-031'] },
            ),
          ],
        },
      ),
    ],
    edges: arrows(P, [['names', 'objects', 'name']]),
  },
);
