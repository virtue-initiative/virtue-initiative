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

const others = `-- One row each.
CREATE TABLE users (
  id BLOB
) WITHOUT ROWID;

@MainActor
func poll() {
}

[DllImport("x")]
public void Start()
{
    go();
}
`.split('\n');

describe('extract in other languages', () => {
  it('takes a SQL table and its comment NO-SPEC', () => {
    expect(extract(others, 'CREATE TABLE users (')).toEqual({ start: 1, end: 4 });
  });
  it('takes a Swift or Kotlin attribute NO-SPEC', () => {
    expect(extract(others, 'func poll(')).toEqual({ start: 6, end: 8 });
  });
  it('takes a C# method with its brace on the next line NO-SPEC', () => {
    expect(extract(others, 'public void Start(')).toEqual({ start: 10, end: 14 });
  });
});
