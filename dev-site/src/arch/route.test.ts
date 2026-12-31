import { describe, expect, it } from 'vitest';
import { crosses, route, wrapLabel } from './route';

describe('arrows', () => {
  const box = (x: number, y: number) => ({ x, y, w: 100, h: 60 });
  const boxes = [box(20, 20), box(200, 20), box(380, 20)];

  it('goes around a box in the way, and keeps its label off every box NO-SPEC', () => {
    const [arrow] = route([{ from: boxes[0], to: boxes[2], label: 'events' }], boxes, {
      w: 500,
      h: 200,
    });
    expect(arrow.points.length).toBeGreaterThan(2);
    arrow.points.slice(1).forEach((point, i) => {
      for (const b of boxes) expect(crosses(arrow.points[i], point, b)).toBe(false);
    });
    for (const b of boxes) {
      expect(crosses([arrow.label.x, arrow.label.y], [arrow.label.x, arrow.label.y], b)).toBe(
        false,
      );
    }
  });

  it('draws a straight line between neighbours NO-SPEC', () => {
    const [arrow] = route([{ from: boxes[0], to: boxes[1], label: 'x' }], boxes, {
      w: 500,
      h: 200,
    });
    expect(arrow.points).toHaveLength(2);
  });

  it('wraps long labels NO-SPEC', () => {
    expect(wrapLabel('the same, still encrypted')).toEqual(['the', 'same,', 'still', 'encrypted']);
  });
});
