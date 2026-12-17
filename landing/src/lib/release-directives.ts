// LAND-015: the `release` and `until` container directives, and the link check.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkDirective from 'remark-directive';
import { visit, SKIP } from 'unist-util-visit';
import { isReleased, mustParse, type Gate } from './release-gate';

type Node = any;

// `:::release{version="0.1.11"}` keeps its content once 0.1.11 is stable, and on staging.
// `:::until{version="0.1.11"}` keeps its content only before that. The directive syntax also
// reads a stray `:word` in ordinary prose as a directive, so every directive that is not one of
// ours goes back to the text it came from.
export function remarkReleaseDirectives(options: { gate: Gate | (() => Gate) }) {
  return (tree: Node, file: { value?: unknown }) => {
    const gate = typeof options.gate === 'function' ? options.gate() : options.gate;
    const source = String(file.value ?? '');
    const raw = (node: Node) =>
      source.slice(node.position?.start?.offset ?? 0, node.position?.end?.offset ?? 0);

    visit(tree, (node: Node, index: number | undefined, parent: Node) => {
      if (!parent || index === undefined) return;
      const type = node.type as string;
      if (type !== 'containerDirective' && type !== 'leafDirective' && type !== 'textDirective') {
        return;
      }
      const ours =
        type === 'containerDirective' && (node.name === 'release' || node.name === 'until');
      if (!ours) {
        const text = { type: 'text', value: raw(node) };
        parent.children[index] =
          type === 'textDirective' ? text : { type: 'paragraph', children: [text] };
        return SKIP;
      }
      const version = node.attributes?.version;
      if (typeof version !== 'string') {
        throw new Error(`:::${node.name} needs a version, like :::${node.name}{version="0.1.11"}.`);
      }
      mustParse(version);
      const released = isReleased(version, gate);
      // On staging `released` is always true, so `release` shows and `until` does not.
      const show = node.name === 'release' ? released : !released;
      const replacement = show ? node.children : [];
      parent.children.splice(index, 1, ...replacement);
      // Look at the spliced-in content again, since it can hold more directives.
      return index;
    });
  };
}

// For tests and the link check: markdown in, the markdown tree out, with the directives applied.
export function applyDirectives(markdown: string, gate: Gate): Node {
  const processor = unified()
    .use(remarkParse)
    .use(remarkDirective)
    .use(remarkReleaseDirectives, { gate });
  const file: any = { value: markdown };
  const tree = processor.parse(markdown);
  processor.runSync(tree, file);
  return tree;
}

// The site paths a page's visible text links to, with no query, fragment or trailing slash.
export function linkedPaths(markdown: string, gate: Gate): string[] {
  const tree = applyDirectives(markdown, gate);
  const found = new Set<string>();
  const add = (url: string) => {
    if (!url.startsWith('/') || url.startsWith('//')) return;
    found.add(url.replace(/[?#].*$/, '').replace(/(.)\/$/, '$1'));
  };
  visit(tree, (node: Node) => {
    if ((node.type === 'link' || node.type === 'definition') && typeof node.url === 'string') {
      add(node.url);
    } else if (node.type === 'html' || node.type === 'mdxJsxFlowElement') {
      for (const match of String(node.value ?? '').matchAll(/href\s*=\s*["']([^"']+)["']/g)) {
        add(match[1]);
      }
    }
  });
  return [...found];
}

export type SitePage = { file: string; href: string; release?: string; markdown: string };

// Names every visible page that links to a page the prod site holds back.
export function brokenReleaseLinks(
  pages: SitePage[],
  gate: Gate,
): { from: SitePage; to: SitePage }[] {
  if (gate.kind === 'open') return [];
  const held = new Map<string, SitePage>();
  for (const page of pages) {
    if (page.release !== undefined && !isReleased(page.release, gate)) held.set(page.href, page);
  }
  const broken: { from: SitePage; to: SitePage }[] = [];
  for (const page of pages) {
    if (held.has(page.href)) continue;
    for (const path of linkedPaths(page.markdown, gate)) {
      const target = held.get(path);
      if (target) broken.push({ from: page, to: target });
    }
  }
  return broken;
}

export function brokenLinkMessage(broken: { from: SitePage; to: SitePage }[]): string {
  return [
    'Pages in the production site link to pages it holds back until their release:',
    ...broken.map(
      ({ from, to }) =>
        `  ${from.file} links to ${to.href} (${to.file}, release ${to.release}). ` +
        'Put the link inside :::release{version="' +
        to.release +
        '"} or link it once that version ships.',
    ),
  ].join('\n');
}
