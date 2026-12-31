import { describe, expect, it } from 'vitest';
import { extract } from './extract';

const lines = `use x;

/// Adds.
#[inline]
pub fn add(
    a: u8,
) -> u8 {
    if a > 1 {
        a
    }
}

pub struct Empty;

app.post(
  '/batch',
  async (c) => {
    go();
  },
);
`.split('\n');

describe('extract', () => {
  it('takes the comments, a long signature and the body NO-SPEC', () => {
    expect(extract(lines, 'pub fn add(')).toEqual({ start: 3, end: 11 });
  });
  it('takes a declaration of one line NO-SPEC', () => {
    expect(extract(lines, 'pub struct Empty')).toEqual({ start: 13, end: 13 });
  });
  it('takes the whole call around a route NO-SPEC', () => {
    expect(extract(lines, "'/batch',")).toEqual({ start: 15, end: 20 });
  });
  it('finds nothing that is not there NO-SPEC', () => {
    expect(extract(lines, 'nope')).toBeUndefined();
  });
});
