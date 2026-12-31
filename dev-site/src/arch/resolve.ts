// Build time only: finds the line of each thing the map names, at the commit the links point to.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Resolved } from './links';
import { allCalls, BOUNDARIES } from './boundaries';
import { MAP } from './map';
import type { Node } from './types';

const git = (args: string[], cwd?: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

/** The build's commit, or where it left staging if GitHub may not have it yet. */
function commit(root: string): string {
  const sha = process.env.GITHUB_SHA || git(['rev-parse', 'HEAD'], root);
  try {
    git(['merge-base', '--is-ancestor', sha, 'origin/staging'], root);
    return sha;
  } catch {
    try {
      return git(['merge-base', 'HEAD', 'origin/staging'], root);
    } catch {
      return sha;
    }
  }
}

type Repo = { root: string; sha: string; lines: (file: string) => string[] };
let opened: Repo | undefined;

/** The repo at the commit the links point to. */
export function repo(): Repo {
  if (opened) return opened;
  const root = git(['rev-parse', '--show-toplevel']);
  const sha = commit(root);
  const files = new Map<string, string[]>();
  const lines = (file: string) => {
    let text = files.get(file);
    if (!text) {
      let source: string;
      try {
        source = git(['show', `${sha}:${file}`], root);
      } catch {
        source = readFileSync(join(root, file), 'utf8');
      }
      files.set(file, (text = source.split('\n')));
    }
    return text;
  };
  return (opened = { root, sha, lines });
}

export function resolveLinks(): Resolved {
  const { root, sha, lines } = repo();
  // The prefix table in the root AGENTS.md says which file holds each spec ID.
  const specFiles = new Map(
    [
      ...readFileSync(join(root, 'AGENTS.md'), 'utf8').matchAll(
        /^\|\s*`([A-Z]+)`\s*\|\s*`([^`]+)`\s*\|/gm,
      ),
    ].map((m) => [m[1], m[2]]),
  );

  const resolved: Resolved = { sha, code: {}, specs: {} };
  const visit = (node: Pick<Node, 'code' | 'specs' | 'children'>) => {
    for (const ref of node.code ?? []) {
      if (!ref.find) continue;
      const line = lines(ref.file).findIndex((l) => l.includes(ref.find!)) + 1;
      if (line) resolved.code[`${ref.file}|${ref.find}`] = line;
    }
    for (const id of node.specs ?? []) {
      const file = specFiles.get(id.split('-')[0]);
      if (!file) continue;
      const heading = new RegExp(`^#{2,4} ${id}\\b\\s*[:.-]?\\s*(.*)$`);
      const index = lines(file).findIndex((l) => heading.test(l));
      if (index >= 0) {
        const title = heading.exec(lines(file)[index])![1].replace(/`/g, '');
        resolved.specs[id] = { file, line: index + 1, title };
      }
    }
    node.children?.forEach(visit);
  };
  MAP.forEach(visit);
  for (const boundary of BOUNDARIES) [boundary, ...allCalls(boundary)].forEach(visit);
  return resolved;
}
