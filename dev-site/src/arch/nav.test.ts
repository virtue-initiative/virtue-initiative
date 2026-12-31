import { describe, expect, it } from 'vitest';
import {
  atLevel,
  canOpen,
  changeLevel,
  edgesFor,
  findNode,
  findWalk,
  fromUrl,
  goToStep,
  historyMode,
  levelAvailable,
  moveStep,
  nearest,
  open,
  parentOf,
  sceneParent,
  select,
  setLevel,
  shownSteps,
  siblingsOf,
  toUrl,
  type State,
} from './nav';

const start = (at: string): State => fromUrl(`?at=${at}`);

describe('paths', () => {
  it('finds a node, its parent and its siblings NO-SPEC', () => {
    expect(findNode('device/core/screenshot/plan')?.name).toBe('plan');
    expect(findNode('device/nope')).toBeUndefined();
    expect(parentOf('device/core')).toBe('device');
    expect(siblingsOf('device/core')).toEqual(['device/apps', 'device/core']);
  });

  it('picks the edges of each scene NO-SPEC', () => {
    expect(edgesFor(1, '')[0].from).toBe('person');
    expect(edgesFor(2, '')[0].from).toBe('device/apps');
    expect(sceneParent('device/core/screenshot/plan', 4)).toBe('device/core/screenshot');
    expect(edgesFor(3, 'device/core').length).toBeGreaterThan(0);
    expect(edgesFor(4, 'device/core/screenshot')[0].label).toBe('due');
  });
});

describe('levels', () => {
  it('goes up to the ancestor and back down to the child last visited NO-SPEC', () => {
    const deep = start('device/core/screenshot/redact');
    const top = setLevel(deep, 1);
    expect(top.at).toBe('device');
    expect(setLevel(top, 4).at).toBe('device/core/screenshot/redact');
    expect(setLevel(setLevel(deep, 2), 3).at).toBe('device/core/screenshot');
  });

  it('takes the first child when none was visited NO-SPEC', () => {
    expect(setLevel(start('device'), 2).at).toBe('device/apps');
    expect(atLevel('device/core', 4, {})).toBe('device/core/daemon/run-forever');
  });

  it('follows deeper from the person to the device NO-SPEC', () => {
    expect(open(start('person'), 'person').at).toBe('device/apps');
    expect(setLevel(start('person'), 3).at).toBe('device/apps/hooks');
  });

  it('stops where nothing is drawn NO-SPEC', () => {
    const d1 = start('server/d1');
    expect(canOpen(d1, 'server/d1')).toBe(false);
    expect(levelAvailable(d1, 3)).toBe(false);
    expect(levelAvailable(d1, 1)).toBe(true);
    expect(setLevel(d1, 4)).toBe(d1);
  });

  it('keeps level 2 when the person is selected among the parts NO-SPEC', () => {
    const state = select(start('device/apps'), 'person', 2);
    expect(toUrl(state)).toBe('?at=person&level=2');
    expect(fromUrl(toUrl(state)).level).toBe(2);
    expect(setLevel(state, 1).at).toBe('person');
  });
});

describe('the source', () => {
  it('shows the same function as level 4, and keeps the place NO-SPEC', () => {
    const plan = start('device/core/screenshot/plan');
    const source = open(plan, plan.at);
    expect(source).toMatchObject({ at: plan.at, level: 5 });
    expect(fromUrl(toUrl(source))).toMatchObject({ at: plan.at, level: 5 });
    expect(setLevel(source, 4)).toMatchObject({ at: plan.at, level: 4 });
    expect(setLevel(setLevel(source, 1), 5)).toMatchObject({ at: plan.at, level: 5 });
    expect(canOpen(source, plan.at)).toBe(false);
    expect(levelAvailable(start('server/d1'), 5)).toBe(false);
  });

  it('follows a walk with the steps of level 4 NO-SPEC', () => {
    const walk = findWalk('screenshot')!;
    expect(shownSteps(walk, 5)).toEqual(shownSteps(walk, 4));
    const first = goToStep(start('device'), 'screenshot', 'wake', 5);
    expect(moveStep(first, 1)).toMatchObject({ level: 5, step: 'plan' });
  });
});

describe('URL', () => {
  it('defaults to the device at level 1 NO-SPEC', () => {
    expect(fromUrl('')).toEqual({ at: 'device', level: 1, last: {} });
  });

  it('falls back to the nearest valid value NO-SPEC', () => {
    expect(fromUrl('?at=device/core/nope/x').at).toBe('device/core');
    expect(fromUrl('?at=zzz').at).toBe('device');
    expect(fromUrl('?at=device&walk=zzz').walk).toBeUndefined();
    expect(fromUrl('?at=device&walk=screenshot&step=zzz').step).toBe('wake');
    expect(fromUrl('?walk=screenshot&step=store').at).toBe('server');
  });

  it('round trips a walk NO-SPEC', () => {
    const url = '?at=device/core/screenshot&walk=screenshot&step=rate';
    expect(toUrl(fromUrl(url))).toBe(url);
  });

  it('pushes for a new level or picture, and replaces within one NO-SPEC', () => {
    const plan = start('device/core/screenshot/plan');
    expect(historyMode(plan, select(plan, 'device/core/screenshot/commit'))).toBe('replace');
    expect(historyMode(plan, setLevel(plan, 3))).toBe('push');
    expect(historyMode(plan, select(plan, 'device/core/upload/enqueue'))).toBe('push');
  });
});

describe('walkthrough', () => {
  const walk = findWalk('screenshot')!;

  it('counts only the steps with a view at the level NO-SPEC', () => {
    expect(shownSteps(walk, 1).map((s) => s.id)).toEqual([
      'wake',
      'hide',
      'encrypt',
      'store',
      'open',
    ]);
    const first = goToStep(start('device'), 'screenshot');
    expect(moveStep(first, 1).step).toBe('hide');
    expect(moveStep(first, -1)).toBe(first);
  });

  it('keeps the step across levels, or takes the nearest earlier one NO-SPEC', () => {
    const changed = goToStep(start('device/core/daemon/run-forever'), 'screenshot', 'changed');
    expect(changeLevel(changed, 3)).toMatchObject({ step: 'capture', at: 'device/apps/hooks' });
    expect(changeLevel(changed, 1)).toMatchObject({ step: 'wake', at: 'device' });
    const hide = goToStep(start('device'), 'screenshot', 'hide');
    expect(changeLevel(hide, 4)).toMatchObject({
      step: 'hide',
      at: 'device/core/screenshot/redact',
    });
  });
});

describe('moving between boxes', () => {
  const box = (x: number, y: number) => ({ x, y, w: 10, h: 10 });
  const rects = { a: box(0, 0), b: box(40, 0), c: box(0, 40), d: box(40, 40) };

  it('takes the nearest box in a direction NO-SPEC', () => {
    expect(nearest(rects, 'a', 'right')).toBe('b');
    expect(nearest(rects, 'a', 'down')).toBe('c');
    expect(nearest(rects, 'a', 'left')).toBeUndefined();
  });
});
