// Draws the picture's arrows: right-angled lines that go around boxes, and labels that stay off them.
import type { Rect } from './nav';

export type Point = [x: number, y: number];
export type Arrow = { from: Rect; to: Rect; label: string };
export type Routed = { points: Point[]; lines: string[]; label: Rect };

/** How far a line keeps from a box. */
const MARGIN = 12;
const CHAR_WIDTH = 6.7;
const LINE_HEIGHT = 13;
const TURN_COST = 40;

type Port = { at: Point; out: Point; side: number; cost: number };

function ports(rect: Rect, other: Rect): Port[] {
  const result: Port[] = [];
  const spots = (start: number, size: number, otherStart: number, otherSize: number) => {
    const middle = start + size / 2;
    const list = [middle, middle - size / 4, middle + size / 4];
    // Where the two boxes overlap, a straight line may be possible.
    const low = Math.max(start, otherStart);
    const high = Math.min(start + size, otherStart + otherSize);
    if (high - low > 16) list.push((low + high) / 2);
    return list.map((v) => ({ v, cost: Math.abs(v - middle) * 0.3 }));
  };
  for (const { v, cost } of spots(rect.x, rect.w, other.x, other.w)) {
    result.push({ at: [v, rect.y], out: [v, rect.y - MARGIN], side: 0, cost });
    result.push({ at: [v, rect.y + rect.h], out: [v, rect.y + rect.h + MARGIN], side: 2, cost });
  }
  for (const { v, cost } of spots(rect.y, rect.h, other.y, other.h)) {
    result.push({ at: [rect.x, v], out: [rect.x - MARGIN, v], side: 3, cost });
    result.push({ at: [rect.x + rect.w, v], out: [rect.x + rect.w + MARGIN, v], side: 1, cost });
  }
  return result;
}

/** True when a horizontal or vertical segment passes through the box or its margin. */
export function crosses(a: Point, b: Point, rect: Rect, margin = 0): boolean {
  return (
    Math.max(a[0], b[0]) > rect.x - margin &&
    Math.min(a[0], b[0]) < rect.x + rect.w + margin &&
    Math.max(a[1], b[1]) > rect.y - margin &&
    Math.min(a[1], b[1]) < rect.y + rect.h + margin
  );
}

function axis(values: number[]): number[] {
  const sorted = [...new Set(values.map((v) => Math.round(v * 10) / 10))].sort((a, b) => a - b);
  const all = [...sorted];
  // Lanes in the middle of each gap, so lines and labels have room.
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 12) all.push(Math.round((sorted[i] + sorted[i - 1]) * 5) / 10);
  }
  return [...new Set(all)].sort((a, b) => a - b);
}

type Used = { a: Point; b: Point };

function overlap(a: Point, b: Point, used: Used[]): number {
  let total = 0;
  const vertical = a[0] === b[0];
  const [line, along] = vertical ? [0, 1] : [1, 0];
  for (const s of used) {
    if ((s.a[0] === s.b[0]) !== vertical || Math.abs(s.a[line] - a[line]) > 6) continue;
    const low = Math.max(Math.min(a[along], b[along]), Math.min(s.a[along], s.b[along]));
    const high = Math.min(Math.max(a[along], b[along]), Math.max(s.a[along], s.b[along]));
    total += Math.max(0, high - low);
  }
  return total;
}

/** A* over the lanes between boxes. Returns the corner points from one box to the other. */
function path(arrow: Arrow, boxes: Rect[], used: Used[]): Point[] {
  const starts = ports(arrow.from, arrow.to);
  const ends = ports(arrow.to, arrow.from);
  const all = [...starts, ...ends];
  const xs = axis([
    ...boxes.flatMap((b) => [b.x - MARGIN, b.x + b.w + MARGIN]),
    ...all.map((p) => p.out[0]),
  ]);
  const ys = axis([
    ...boxes.flatMap((b) => [b.y - MARGIN, b.y + b.h + MARGIN]),
    ...all.map((p) => p.out[1]),
  ]);
  const index = (values: number[], v: number) => values.indexOf(Math.round(v * 10) / 10);
  const open = (a: Point, b: Point) => !boxes.some((box) => crosses(a, b, box, MARGIN - 1));
  const steps = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  type Item = { x: number; y: number; dir: number; cost: number; prev?: Item; start: Port };
  const queue: Item[] = [];
  const push = (item: Item) => {
    queue.push(item);
    let i = queue.length - 1;
    while (i > 0 && queue[(i - 1) >> 1].cost > item.cost) {
      queue[i] = queue[(i - 1) >> 1];
      i = (i - 1) >> 1;
    }
    queue[i] = item;
  };
  const pop = () => {
    const top = queue[0];
    const item = queue.pop()!;
    if (queue.length) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= queue.length) break;
        if (child + 1 < queue.length && queue[child + 1].cost < queue[child].cost) child++;
        if (queue[child].cost >= item.cost) break;
        queue[i] = queue[child];
        i = child;
      }
      queue[i] = item;
    }
    return top;
  };
  for (const start of starts) {
    if (!open(start.out, start.out)) continue;
    const shared = overlap(start.at, start.out, used) * 8;
    push({
      x: index(xs, start.out[0]),
      y: index(ys, start.out[1]),
      dir: start.side,
      cost: start.cost + shared,
      start,
    });
  }
  const goals = new Map<string, Port>();
  for (const end of ends)
    goals.set(`${index(xs, end.out[0])},${index(ys, end.out[1])},${end.side}`, end);
  const seen = new Set<string>();
  let best: { item: Item; end: Port; cost: number } | undefined;
  while (queue.length) {
    const item = pop();
    if (best && item.cost >= best.cost) break;
    const key = `${item.x},${item.y},${item.dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (let side = 0; side < 4; side++) {
      const end = goals.get(`${item.x},${item.y},${side}`);
      if (!end) continue;
      const inward = (side + 2) % 4;
      if (item.dir === side) continue;
      const cost =
        item.cost +
        end.cost +
        (item.dir === inward ? 0 : TURN_COST) +
        overlap(end.out, end.at, used) * 8;
      if (!best || cost < best.cost) best = { item, end, cost };
    }
    const here: Point = [xs[item.x], ys[item.y]];
    for (let dir = 0; dir < 4; dir++) {
      if (dir === (item.dir + 2) % 4) continue;
      const x = item.x + steps[dir][0];
      const y = item.y + steps[dir][1];
      if (x < 0 || y < 0 || x >= xs.length || y >= ys.length) continue;
      const next: Point = [xs[x], ys[y]];
      if (!open(here, next)) continue;
      const length = Math.abs(next[0] - here[0]) + Math.abs(next[1] - here[1]);
      const cost =
        item.cost + length + (dir === item.dir ? 0 : TURN_COST) + overlap(here, next, used) * 3;
      push({ x, y, dir, cost, prev: item, start: item.start });
    }
  }
  if (!best) return [];
  const points: Point[] = [best.end.at];
  for (let item: Item | undefined = best.item; item; item = item.prev) {
    points.push([xs[item.x], ys[item.y]]);
  }
  points.push(best.item.start.at);
  points.reverse();
  // Drop points in the middle of a straight run.
  return points.filter((p, i) => {
    const before = points[i - 1];
    const after = points[i + 1];
    if (!before || !after) return true;
    return !(before[0] === p[0] && p[0] === after[0]) && !(before[1] === p[1] && p[1] === after[1]);
  });
}

export function wrapLabel(label: string, width = 8): string[] {
  const lines: string[] = [];
  for (const word of label.split(' ')) {
    const current = lines[lines.length - 1];
    if (current !== undefined && `${current} ${word}`.length <= width) {
      lines[lines.length - 1] = `${current} ${word}`;
    } else lines.push(word);
  }
  return lines;
}

const area = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

function placeLabel(
  lines: string[],
  points: Point[],
  boxes: Rect[],
  placed: Rect[],
  others: Used[],
  bounds: { w: number; h: number },
): Rect {
  const w = Math.max(...lines.map((l) => l.length)) * CHAR_WIDTH + 4;
  const h = lines.length * LINE_HEIGHT + 2;
  let best: Rect = { x: 0, y: 0, w, h };
  let bestScore = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
    const vertical = a[0] === b[0];
    for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      const spots: [number, number][] = vertical
        ? [
            [x + 5, y - h / 2],
            [x - w - 5, y - h / 2],
            [x - w / 2, y - h / 2],
          ]
        : [
            [x - w / 2, y - h - 3],
            [x - w / 2, y + 3],
            [x - w / 2, y - h / 2],
          ];
      spots.forEach(([left, top], n) => {
        const rect = { x: left, y: top, w, h };
        let score = n * 4 + Math.abs(t - 0.5) * 20 - Math.min(length, 200) * 0.05;
        for (const box of boxes) score += area(rect, box) * 10;
        for (const label of placed) score += area(rect, label) * 8;
        for (const s of others) {
          if (crosses(s.a, s.b, rect)) score += 120;
          // Close to another line, it reads as that line's label.
          else if (crosses(s.a, s.b, rect, 14)) score += 40;
        }
        // Sitting on its own line hides it, so only as a last resort.
        if (n === 2) score += 25;
        score += (w * h - area(rect, { x: 0, y: 0, ...bounds })) * 20;
        if (score < bestScore) [best, bestScore] = [rect, score];
      });
    }
  }
  return best;
}

export function route(arrows: Arrow[], boxes: Rect[], bounds: { w: number; h: number }): Routed[] {
  const used: Used[] = [];
  const segments: Used[][] = [];
  const paths = arrows.map((arrow) => {
    const points = path(arrow, boxes, used);
    const own = points.slice(1).map((b, i) => ({ a: points[i], b }));
    segments.push(own);
    used.push(...own);
    return points;
  });
  const placed: Rect[] = [];
  return paths.map((points, i) => {
    const lines = wrapLabel(arrows[i].label);
    const others = segments.flatMap((s, j) => (i === j ? [] : s));
    const label = placeLabel(lines, points, boxes, placed, others, bounds);
    placed.push(label);
    return { points, lines, label };
  });
}
