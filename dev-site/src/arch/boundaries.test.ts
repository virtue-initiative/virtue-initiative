import { describe, expect, it } from 'vitest';
import { BOUNDARIES, boundaryBetween, boundaryFor, crossingsAt } from './boundaries';
import {
  changeLevel,
  cross,
  crossingInto,
  findWalk,
  fromUrl,
  historyMode,
  leaveBoundary,
  placeName,
  select,
  toUrl,
} from './nav';

describe('boundaries', () => {
  it('opens from the arrow between two parts NO-SPEC', () => {
    expect(boundaryFor('device/core', 'server/api')?.id).toBe('core-api');
    // The core and the web app meet through storage.
    expect(boundaryFor('server/r2', 'partner/web')?.id).toBe('core-web');
    expect(boundaryFor('server/api', 'device/core')).toBeUndefined();
    expect(boundaryBetween('server/api', 'device/core')?.id).toBe('core-api');
  });

  it('finds the calls at a function, a module and a part NO-SPEC', () => {
    const at = (path: string) => crossingsAt(path).map((c) => `${c.way} ${c.call.id}`);
    expect(at('server/api/device-routes/post-batch')).toContain('in batch');
    expect(at('server/api/device-routes/post-batch')).toContain('out put');
    expect(at('server/api/device-routes')).toContain('in batch');
    expect(at('device/core/screenshot/shrink')).toEqual([]);
  });

  it('gives every call its own id NO-SPEC', () => {
    for (const boundary of BOUNDARIES) {
      const ids = boundary.groups.flatMap((g) => g.calls.map((c) => c.id));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('an open boundary', () => {
  const start = select(fromUrl(''), 'server/api/device-routes');
  const open = cross(start, 'core-api', 'batch');

  it('survives a reload and keeps the place on the map NO-SPEC', () => {
    expect(toUrl(open)).toBe('?at=server/api/device-routes&via=core-api&call=batch');
    expect(fromUrl(toUrl(open))).toMatchObject({
      at: start.at,
      level: 3,
      via: 'core-api',
      call: 'batch',
    });
    expect(fromUrl('?at=server/api&via=nowhere').via).toBeUndefined();
    expect(historyMode(start, open)).toBe('push');
  });

  it('closes for a level, a box or the way back NO-SPEC', () => {
    expect(leaveBoundary(open).at).toBe(start.at);
    for (const next of [leaveBoundary(open), changeLevel(open, 3), changeLevel(open, 2)]) {
      expect(next.via).toBeUndefined();
    }
    expect(select(open, 'device/core').via).toBeUndefined();
  });

  it('has a name for its comments NO-SPEC', () => {
    expect(placeName('via/core-api')).toBe('The Rust core and the API');
    expect(placeName('via/nowhere')).toBeUndefined();
  });
});

describe('a walkthrough', () => {
  it('says when a step crosses a boundary, and with which call NO-SPEC', () => {
    const walk = findWalk('new-device')!;
    expect(crossingInto(walk, 'register', 4)).toMatchObject({
      boundary: { id: 'core-api' },
      call: 'register',
    });
    expect(crossingInto(walk, 'derive', 4)).toBeUndefined();
    expect(crossingInto(walk, 'type', 4)).toBeUndefined();
    expect(crossingInto(walk, 'register', 1)).toBeUndefined();
  });
});
