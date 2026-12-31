// Pure logic for the architecture map: paths, levels, URLs, walkthroughs and moving between boxes.
import { allCalls, boundaryBetween, crossingsAt, findBoundary, type Crossing } from './boundaries';
import { FLOWS } from './flows';
import { IDEA_EDGES, MAP, PART_EDGES } from './map';
import type { Depth, Edge, Level, Node, Step, View, Walkthrough } from './types';
import { WALKTHROUGHS } from './walkthroughs';

export const DEFAULT_AT = 'device';

export type State = {
  at: string;
  /**
   * The depth of `at`, except for a box with no parts (the person) shown among the parts, and
   * for level 5, which shows the source of a level 4 node.
   */
  level: Level;
  walk?: string;
  step?: string;
  /** The open boundary, shown in place of the picture, and the call open in it. */
  via?: string;
  call?: string;
  /** The child last visited under each node, kept in memory. */
  last: Record<string, string>;
};

export const depthOf = (path: string) => path.split('/').length;
/** How deep the node for a level sits. */
export const nodeDepth = (level: Level) => Math.min(level, 4) as Depth;
export const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');
export const ancestorAt = (path: string, depth: number) =>
  path.split('/').slice(0, depth).join('/');

export function findNode(path: string): Node | undefined {
  let nodes: Node[] | undefined = MAP;
  let node: Node | undefined;
  for (const id of path.split('/')) {
    node = nodes?.find((n) => n.id === id);
    if (!node) return undefined;
    nodes = node.children;
  }
  return node;
}

/** The name of a place that a comment is about: a box, or a boundary as `via/ID`. */
export function placeName(at: string): string | undefined {
  if (at === 'data/all') return 'All the data';
  if (at.startsWith('data/')) return FLOWS.find((f) => f.id === at.slice(5))?.name;
  return at.startsWith('via/') ? findBoundary(at.slice(4))?.name : findNode(at)?.name;
}

export function childPaths(path: string): string[] {
  const nodes = path ? (findNode(path)?.children ?? []) : MAP;
  return nodes.map((n) => (path ? `${path}/${n.id}` : n.id));
}

export const siblingsOf = (path: string) => childPaths(parentOf(path));

/** The node whose children fill the picture. Empty for levels 1 and 2, which show the whole map. */
export function sceneParent(at: string, level: Level): string {
  return level <= 2 ? '' : ancestorAt(at, level - 1);
}

export function edgesFor(level: Level, parent: string): Edge[] {
  if (level === 1) return IDEA_EDGES;
  if (level === 2) return PART_EDGES;
  return findNode(parent)?.edges ?? [];
}

/** One step down from a node, or undefined when nothing is drawn below it. */
export function descend(path: string, last: Record<string, string>): string | undefined {
  const node = findNode(path);
  if (!node) return undefined;
  const children = childPaths(path);
  if (children.length) return children.includes(last[path]) ? last[path] : children[0];
  return node.deeper ? descend(node.deeper, last) : undefined;
}

/** The node that stands for `path` at a level: an ancestor, or a descendant. */
export function atLevel(
  path: string,
  level: Level,
  last: Record<string, string>,
): string | undefined {
  const depth = nodeDepth(level);
  if (depth <= depthOf(path)) return ancestorAt(path, depth);
  let current: string | undefined = path;
  while (current && depthOf(current) < depth) current = descend(current, last);
  return current;
}

/** Selects a node, remembering the way down to it. */
export function select(state: State, at: string, level = depthOf(at) as Level): State {
  const last = { ...state.last };
  for (let d = 2; d <= depthOf(at); d++) last[ancestorAt(at, d - 1)] = ancestorAt(at, d);
  return { ...state, at, level, last, via: undefined, call: undefined };
}

/** Opens a boundary, or one call in it. The place on the map is kept for the way back. */
export const cross = (state: State, via: string, call?: string): State => ({
  ...state,
  via,
  call,
});

export const leaveBoundary = (state: State): State =>
  state.via ? { ...state, via: undefined, call: undefined } : state;

/** Changes level and keeps the place. Returns the state unchanged when nothing is drawn there. */
export function setLevel(state: State, level: Level): State {
  if (level === state.level) return state;
  // Remember where we are now, so coming back down returns here.
  const here = select(state, state.at, state.level);
  const at = atLevel(here.at, level, here.last);
  return at ? select(here, at, level > depthOf(at) ? level : undefined) : state;
}

/** Opens a box: one level deeper, into it. */
export function open(state: State, path: string): State {
  if (state.level >= 5) return state;
  const level = (state.level + 1) as Level;
  const here = select(state, path, state.level);
  const at = atLevel(path, level, here.last);
  return at ? select(here, at, level) : state;
}

export const canOpen = (state: State, path: string) =>
  state.level < 5 && atLevel(path, (state.level + 1) as Level, state.last) !== undefined;

export const findWalk = (id?: string): Walkthrough | undefined =>
  WALKTHROUGHS.find((w) => w.id === id);

/** What a step says at a level. Level 5 shows the source of what level 4 is about. */
export const viewAt = (step: Step, level: Level): View | undefined => step.views[nodeDepth(level)];

export const shownSteps = (walk: Walkthrough, level: Level): Step[] =>
  walk.steps.filter((s) => viewAt(s, level));

/** The same step if it has a view at the level, else the nearest earlier one, else the first. */
export function nearestStep(walk: Walkthrough, stepId: string | undefined, level: Level) {
  const index = walk.steps.findIndex((s) => s.id === stepId);
  for (let i = index; i >= 0; i--) if (viewAt(walk.steps[i], level)) return walk.steps[i];
  return shownSteps(walk, level)[0];
}

export function goToStep(
  state: State,
  walkId: string,
  stepId?: string,
  level = state.level,
): State {
  const walk = findWalk(walkId);
  const step = walk && nearestStep(walk, stepId, level);
  if (!step) return state;
  return { ...select(state, viewAt(step, level)!.at, level), walk: walkId, step: step.id };
}

/** The boundary a step crosses to get here from the step before, and the call that does it. */
export function crossingInto(
  walk: Walkthrough,
  stepId: string | undefined,
  level: Level,
): { boundary: Crossing['boundary']; call?: string } | undefined {
  if (level < 2) return undefined;
  const steps = shownSteps(walk, level);
  const index = steps.findIndex((s) => s.id === stepId);
  if (index < 1) return undefined;
  const from = viewAt(steps[index - 1], level)!.at;
  const to = viewAt(steps[index], level)!.at;
  if (depthOf(from) < 2 || depthOf(to) < 2) return undefined;
  const boundary = boundaryBetween(ancestorAt(from, 2), ancestorAt(to, 2));
  if (!boundary || ancestorAt(from, 2) === ancestorAt(to, 2)) return undefined;
  // Name the call only when the step's code is at one end of exactly one.
  const deep = steps[index].views[4]?.at ?? to;
  const calls = crossingsAt(deep).filter((c) => c.boundary === boundary);
  return { boundary, call: calls.length === 1 ? calls[0].call.id : undefined };
}

export const leaveWalk = (state: State): State => ({ ...state, walk: undefined, step: undefined });

/** Next (1) or previous (-1) shown step. Stays put at either end. */
export function moveStep(state: State, by: 1 | -1): State {
  const walk = findWalk(state.walk);
  if (!walk) return state;
  const steps = shownSteps(walk, state.level);
  const index = steps.findIndex((s) => s.id === state.step);
  const next = steps[index + by];
  return next ? goToStep(state, walk.id, next.id) : state;
}

/** The level control. During a walk it follows the walk, not the place. */
export function changeLevel(from: State, level: Level): State {
  const state = leaveBoundary(from);
  if (level === state.level) return state;
  const walk = findWalk(state.walk);
  if (walk && shownSteps(walk, level).length) return goToStep(state, walk.id, state.step, level);
  return setLevel(state, level);
}

export const levelAvailable = (state: State, level: Level) =>
  level === state.level || changeLevel(state, level).level === level;

/** Reads a query string. Anything unknown falls back to the nearest valid value. */
export function fromUrl(search: string, last: Record<string, string> = {}): State {
  const query = new URLSearchParams(search);
  const parts = (query.get('at') ?? '').split('/');
  while (parts.length && !findNode(parts.join('/'))) parts.pop();
  const known = parts.join('/');
  const at = known || DEFAULT_AT;
  const flat = Number(query.get('level')) === 2 && depthOf(at) === 1 && !findNode(at)?.children;
  const source = Number(query.get('level')) === 5 && depthOf(at) === 4;
  let state = select({ at, level: 1, last }, at, flat ? 2 : source ? 5 : undefined);

  const walk = findWalk(query.get('walk') ?? undefined);
  if (walk) {
    const step = nearestStep(walk, query.get('step') ?? undefined, state.level);
    if (step) {
      // Without a place in the URL, show the step's own node.
      if (!known) state = select(state, viewAt(step, state.level)!.at, state.level);
      state = { ...state, walk: walk.id, step: step.id };
    }
  }
  const boundary = findBoundary(query.get('via') ?? undefined);
  if (!boundary) return state;
  const call = allCalls(boundary).find((c) => c.id === query.get('call'));
  return cross(state, boundary.id, call?.id);
}

export function toUrl(state: State): string {
  const query = [`at=${state.at}`];
  if (state.level !== depthOf(state.at)) query.push(`level=${state.level}`);
  if (state.walk) query.push(`walk=${state.walk}`, `step=${state.step}`);
  if (state.via) query.push(`via=${state.via}`);
  if (state.via && state.call) query.push(`call=${state.call}`);
  return `?${query.join('&')}`;
}

/** A new history entry for a new level or picture, not for moving within one. */
export const historyMode = (from: State, to: State): 'push' | 'replace' =>
  from.via !== to.via ||
  from.level !== to.level ||
  sceneParent(from.at, from.level) !== sceneParent(to.at, to.level)
    ? 'push'
    : 'replace';

export type Rect = { x: number; y: number; w: number; h: number };
export type Direction = 'left' | 'right' | 'up' | 'down';

/** The closest box in a direction, preferring ones in line with the current box. */
export function nearest(
  rects: Record<string, Rect>,
  from: string,
  direction: Direction,
): string | undefined {
  const start = rects[from];
  if (!start) return undefined;
  const horizontal = direction === 'left' || direction === 'right';
  const sign = direction === 'right' || direction === 'down' ? 1 : -1;
  let best: string | undefined;
  let bestScore = Infinity;
  for (const [id, rect] of Object.entries(rects)) {
    const dx = rect.x + rect.w / 2 - (start.x + start.w / 2);
    const dy = rect.y + rect.h / 2 - (start.y + start.h / 2);
    const along = (horizontal ? dx : dy) * sign;
    const across = Math.abs(horizontal ? dy : dx);
    if (id === from || along <= 1) continue;
    const score = along + across * 3;
    if (score < bestScore) [best, bestScore] = [id, score];
  }
  return best;
}
