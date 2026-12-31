#!/usr/bin/env bun
// Checks that everything the architecture map names still exists: files, the declarations in them,
// spec IDs, tests and decision records, and that every path between nodes leads somewhere.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDEA_EDGES, MAP, PART_EDGES } from '../src/arch/map.ts';
import { WALKTHROUGHS } from '../src/arch/walkthroughs.ts';
import type { Edge, Node } from '../src/arch/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const problems: string[] = [];

const specIds = new Set<string>();
for (const dir of [
  'api',
  'api-donate',
  'web',
  'client/core',
  'client',
  'batch-format',
  'landing',
]) {
  const text = readFileSync(join(ROOT, dir, 'SPEC.md'), 'utf8');
  for (const m of text.matchAll(/^#{2,4} ([A-Z]+-\d{3})\b/gm)) specIds.add(m[1]);
}
const decisions = new Set(
  readdirSync(join(ROOT, 'docs/decisions')).map((f) => f.replace(/\.md$/, '')),
);

const depths = new Map<string, number>();
const edges: { edge: Edge; where: string }[] = [
  ...IDEA_EDGES.map((edge) => ({ edge, where: 'IDEA_EDGES' })),
  ...PART_EDGES.map((edge) => ({ edge, where: 'PART_EDGES' })),
];

function checkFile(where: string, file: string, find?: string) {
  const path = join(ROOT, file);
  if (!existsSync(path)) return problems.push(`${where}: ${file} does not exist`);
  if (find && !readFileSync(path, 'utf8').includes(find)) {
    problems.push(`${where}: "${find}" is not in ${file}`);
  }
}

function visit(nodes: Node[], parent: string, depth: number) {
  const cells = new Set<string>();
  for (const node of nodes) {
    const path = parent ? `${parent}/${node.id}` : node.id;
    if (depths.has(path)) problems.push(`${path}: used twice`);
    depths.set(path, depth);
    if (cells.has(node.at.join())) problems.push(`${path}: shares its place in the picture`);
    cells.add(node.at.join());
    for (const ref of node.code ?? []) checkFile(path, ref.file, ref.find);
    for (const file of node.tests ?? []) checkFile(path, file);
    for (const doc of node.docs ?? []) checkFile(path, doc.file);
    for (const id of node.specs ?? []) {
      if (!specIds.has(id)) problems.push(`${path}: no spec section ${id}`);
    }
    if (node.why && !decisions.has(node.why.decision)) {
      problems.push(`${path}: no decision ${node.why.decision}`);
    }
    for (const edge of node.edges ?? []) edges.push({ edge, where: path });
    if (depth === 4 && node.children) problems.push(`${path}: nothing goes below level 4`);
    visit(node.children ?? [], path, depth + 1);
  }
}
visit(MAP, '', 1);

for (const { edge, where } of edges) {
  for (const end of [edge.from, edge.to]) {
    if (!depths.has(end)) problems.push(`${where}: an arrow names ${end}, which is not on the map`);
  }
}
for (const walk of WALKTHROUGHS) {
  for (const step of walk.steps) {
    for (const [level, view] of Object.entries(step.views)) {
      const depth = depths.get(view.at);
      if (depth !== Number(level)) {
        problems.push(
          `${walk.id}/${step.id}: level ${level} points at ${view.at} (level ${depth ?? 'none'})`,
        );
      }
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s). Fix src/arch/ to match the code.`);
  process.exit(1);
}
console.log(`The architecture map is up to date: ${depths.size} nodes, ${edges.length} arrows.`);
