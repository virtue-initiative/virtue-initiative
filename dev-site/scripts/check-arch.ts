#!/usr/bin/env bun
// Checks that everything the architecture map names still exists: files, the declarations in them,
// spec IDs, tests and decision records, and that every path between nodes leads somewhere.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDEA_EDGES, MAP, PART_EDGES } from '../src/arch/map.ts';
import { allCalls, BOUNDARIES, boundaryFor, LEFT_OUT } from '../src/arch/boundaries.ts';
import { DATA } from '../src/arch/all-data.ts';
import { FLOWS } from '../src/arch/flows.ts';
import { WALKTHROUGHS } from '../src/arch/walkthroughs.ts';
import { extract } from '../src/arch/extract.ts';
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

/** The code each node shows at level 5. */
const source = new Map<string, string>();
const depths = new Map<string, number>();
const edges: { edge: Edge; where: string }[] = [
  ...IDEA_EDGES.map((edge) => ({ edge, where: 'IDEA_EDGES' })),
  ...PART_EDGES.map((edge) => ({ edge, where: 'PART_EDGES' })),
];

function checkFile(where: string, file: string, find?: string) {
  const path = join(ROOT, file);
  if (!existsSync(path)) return problems.push(`${where}: ${file} does not exist`);
  if (!find) return;
  const lines = readFileSync(path, 'utf8').split('\n');
  const span = extract(lines, find);
  if (!span) return problems.push(`${where}: "${find}" is not in ${file}, or has no end`);
  source.set(where, (source.get(where) ?? '') + lines.slice(span.start - 1, span.end).join('\n'));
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
      for (const mark of view.mark ?? []) {
        if (!source.get(view.at)?.includes(mark)) {
          problems.push(`${walk.id}/${step.id}: "${mark}" is not in the source of ${view.at}`);
        }
      }
      if (depth !== Number(level)) {
        problems.push(
          `${walk.id}/${step.id}: level ${level} points at ${view.at} (level ${depth ?? 'none'})`,
        );
      }
    }
  }
}

// Boundaries: both ends exist, every arrow between parts opens one, and every route is listed.
const listed = new Set<string>();
for (const boundary of BOUNDARIES) {
  const where = `boundary ${boundary.id}`;
  for (const id of boundary.specs ?? []) {
    if (!specIds.has(id)) problems.push(`${where}: no spec section ${id}`);
  }
  for (const doc of boundary.docs ?? []) checkFile(where, doc.file);
  if (boundary.why && !decisions.has(boundary.why.decision)) {
    problems.push(`${where}: no decision ${boundary.why.decision}`);
  }
  const seen = new Set<string>();
  for (const call of allCalls(boundary)) {
    const name = `${where}/${call.id}`;
    if (seen.has(call.id)) problems.push(`${name}: used twice`);
    seen.add(call.id);
    listed.add(call.name);
    for (const path of [...call.from, ...call.to]) {
      if (!depths.has(path)) problems.push(`${name}: ${path} is not on the map`);
    }
    for (const ref of [...(call.send ?? []), ...(call.reply ?? [])]) {
      checkFile(name, ref.file, ref.find);
    }
    for (const id of call.specs ?? []) {
      if (!specIds.has(id)) problems.push(`${name}: no spec section ${id}`);
    }
  }
}
for (const { from, to } of PART_EDGES) {
  if (!boundaryFor(from, to)) problems.push(`no boundary for the arrow from ${from} to ${to}`);
}

for (const flow of FLOWS) {
  for (const stop of flow.stops) {
    const where = `flow ${flow.id}, "${stop.now}"`;
    if (depths.get(stop.code) !== 4) problems.push(`${where}: ${stop.code} is not a function`);
    if (!stop.over) continue;
    const boundary = BOUNDARIES.find((b) => b.id === stop.over!.boundary);
    if (!boundary || !allCalls(boundary).some((c) => c.id === stop.over!.call)) {
      problems.push(`${where}: no call ${stop.over.boundary}/${stop.over.call}`);
    }
    const image = stop.look && 'image' in stop.look && stop.look.image;
    if (image) checkFile(where, `dev-site/public${image}`);
  }
}

/** The tables that a Worker's migrations leave behind, as `api.users`. */
function tablesOf(worker: string): string[] {
  const dir = join(ROOT, worker, 'src/schema/migrations');
  const tables = new Set<string>();
  for (const file of readdirSync(dir).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8').replace(/--.*$/gm, '');
    for (const m of sql.matchAll(
      /\b(?:CREATE TABLE (?:IF NOT EXISTS )?(\w+)|DROP TABLE (?:IF EXISTS )?(\w+)|ALTER TABLE (\w+)\s+RENAME TO (\w+))/g,
    )) {
      if (m[1]) tables.add(m[1]);
      if (m[2]) tables.delete(m[2]);
      if (m[4]) {
        tables.delete(m[3]);
        tables.add(m[4]);
      }
    }
  }
  return [...tables].map((t) => `${worker}.${t}`);
}
const tables = new Set([...tablesOf('api'), ...tablesOf('api-donate')]);
const shown = new Set<string>();
const rows = DATA.flatMap((group) => group.rows);
for (const row of rows) {
  const where = `data ${row.id}`;
  for (const table of row.tables ?? []) {
    shown.add(table);
    if (!tables.has(table)) problems.push(`${where}: no table ${table}`);
  }
  for (const [boundary, id] of row.calls ?? []) {
    const found = BOUNDARIES.find((b) => b.id === boundary);
    if (!found || !allCalls(found).some((c) => c.id === id)) {
      problems.push(`${where}: no call ${boundary}/${id}`);
    }
  }
  if (row.flow && !FLOWS.some((f) => f.id === row.flow)) {
    problems.push(`${where}: no story ${row.flow}`);
  }
  for (const place of row.moves.flat()) {
    if (!row.cells[place]) problems.push(`${where}: an arrow leads to an empty place`);
  }
}
for (const table of tables) {
  if (!shown.has(table)) problems.push(`${table} is in no row of src/arch/all-data.ts`);
}

/** The routes a Worker declares, as `METHOD /path`. */
function routesOf(worker: string): string[] {
  const index = readFileSync(join(ROOT, worker, 'src/index.ts'), 'utf8');
  const found: string[] = [];
  const collect = (text: string, prefix: string) => {
    for (const m of text.matchAll(/^\w+\.(get|post|put|patch|delete)\(\s*'([^']*)'/gm)) {
      const path = `${prefix}${m[2]}`.replace(/\/$/, '') || '/';
      found.push(`${m[1].toUpperCase()} ${path}`);
    }
  };
  collect(index, '');
  const files = new Map(
    [...index.matchAll(/^import (\w+) from '\.\/routes\/([\w-]+)'/gm)].map((m) => [m[1], m[2]]),
  );
  for (const m of index.matchAll(/^app\.route\('([^']*)', (\w+)\)/gm)) {
    const file = files.get(m[2]);
    if (!file) {
      problems.push(`${worker}/src/index.ts: cannot find the file of the routes ${m[2]}`);
      continue;
    }
    const text = readFileSync(join(ROOT, worker, 'src/routes', `${file}.ts`), 'utf8');
    collect(text, m[1].replace(/\/$/, ''));
  }
  return found;
}
const routes = [
  ...routesOf('api').map((name) => ({ name, key: name })),
  ...routesOf('api-donate').map((name) => ({
    name,
    key: name === 'GET /' ? 'api-donate GET /' : name,
  })),
];
for (const { key } of routes) {
  if (!listed.has(key) && !LEFT_OUT[key]) {
    problems.push(`${key} is on no boundary. Add it to src/arch/boundaries.ts.`);
  }
}
const known = new Set(routes.map((r) => r.key));
for (const name of [...listed, ...Object.keys(LEFT_OUT)]) {
  if (/^(api-donate )?[A-Z]+ \//.test(name) && !known.has(name)) {
    problems.push(`src/arch/boundaries.ts names ${name}, which no server has`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s). Fix src/arch/ to match the code.`);
  process.exit(1);
}
console.log(
  `The architecture map is up to date: ${depths.size} nodes, ${edges.length} arrows, ${routes.length} routes, ${rows.length} kinds of data in ${tables.size} tables.`,
);
