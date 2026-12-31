// Build time only: the source behind each level 4 node, colored, with links to the other nodes
// it calls. The browser fetches one node at a time from /arch/source/.
import { basename, extname } from 'node:path';
import { codeToTokensBase, createCssVariablesTheme } from 'shiki';
import { extract } from './extract';
import { symbolOf } from './links';
import { MAP } from './map';
import { repo } from './resolve';
import type { Node } from './types';

/** Text, the kind of token, and the path of the node it calls. */
export type Token = [text: string, kind?: string, to?: string];
export type Block = { file: string; name: string; start: number; end: number; lines: Token[][] };

const theme = createCssVariablesTheme({ name: 'virtue', variablePrefix: '--code-' });
const LANGS: Record<string, 'rust' | 'swift' | 'kotlin' | 'csharp' | 'sql'> = {
  '.rs': 'rust',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.cs': 'csharp',
  '.sql': 'sql',
};
const stem = (file: string) => basename(file).replace(/\.\w+$/, '');

type Target = { path: string; file: string };
const targets = new Map<string, Target[]>();
export const codeNodes: { path: string; node: Node }[] = [];

function visit(nodes: Node[], parent: string, depth: number) {
  for (const node of nodes) {
    const path = parent ? `${parent}/${node.id}` : node.id;
    if (depth === 4) {
      codeNodes.push({ path, node });
      for (const { file, find } of node.code ?? []) {
        if (!find || !/\b(fn|function|struct|trait) /.test(find)) continue;
        const name = symbolOf(find);
        targets.set(name, [...(targets.get(name) ?? []), { path, file }]);
      }
    }
    visit(node.children ?? [], path, depth + 1);
  }
}
visit(MAP, '', 1);

/** The node a call leads to. A short name such as `tick` counts only when its module is clear. */
function callee(name: string, before: string, from: Target): string | undefined {
  const found = targets.get(name);
  if (!found) return undefined;
  const module = /(\w+)::$/.exec(before)?.[1];
  const match =
    found.find((t) => module && stem(t.file) === module) ??
    (!/(::|\.)$/.test(before) ? found.find((t) => t.file === from.file) : undefined) ??
    (found.length === 1 && name.length > 9 ? found[0] : undefined);
  return match && match.path !== from.path ? match.path : undefined;
}

/** Cuts a line's tokens where it calls something on the map. */
function link(tokens: Token[], from: Target): Token[] {
  const line = tokens.map(([text]) => text).join('');
  const calls: { start: number; end: number; to: string }[] = [];
  for (const m of line.matchAll(/\b[A-Za-z_]\w*(?=\()/g)) {
    const before = line.slice(0, m.index);
    if (/\b(fn|function)\s+$/.test(before) || /\/\//.test(before)) continue;
    const to = callee(m[0], before, from);
    if (to) calls.push({ start: m.index, end: m.index + m[0].length, to });
  }
  if (!calls.length) return tokens;
  const cut: Token[] = [];
  let at = 0;
  for (const [text, kind] of tokens) {
    let rest = text;
    while (rest) {
      const call = calls.find((c) => c.end > at);
      const inside = call && at >= call.start;
      const stop = call ? (inside ? call.end : call.start) : Infinity;
      const piece = rest.slice(0, stop - at);
      cut.push(inside ? [piece, kind, call.to] : [piece, kind]);
      at += piece.length;
      rest = rest.slice(piece.length);
    }
  }
  return cut;
}

export async function blocksOf(path: string, node: Pick<Node, 'code'>): Promise<Block[]> {
  const blocks: Block[] = [];
  for (const { file, find } of node.code ?? []) {
    const all = repo().lines(file);
    // A node about a whole file shows all of it.
    const last = all.at(-1) ? all.length : all.length - 1;
    const span = find ? extract(all, find) : { start: 1, end: last };
    if (!span) throw new Error(`${path}: cannot find the end of "${find}" in ${file}`);
    const raw = all.slice(span.start - 1, span.end);
    const margin = Math.min(...raw.filter((l) => l.trim()).map((l) => l.search(/\S/)));
    const code = raw.map((l) => l.slice(margin)).join('\n');
    const lang = LANGS[extname(file)] ?? 'tsx';
    const colored = await codeToTokensBase(code, { lang, theme });
    blocks.push({
      file,
      name: find ? symbolOf(find) : basename(file),
      ...span,
      lines: colored.map((line) =>
        link(
          line.map((t): Token => {
            const kind = /--code-token-([\w-]+)/.exec(t.color ?? '')?.[1];
            return kind ? [t.content, kind] : [t.content];
          }),
          { path, file },
        ),
      ),
    });
  }
  return blocks;
}
