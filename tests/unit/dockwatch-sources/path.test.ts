import { describe, expect, it } from 'vitest';
import { readPath } from '../../../src/services/dockwatch-sources/path.js';

const row = {
  a: { b: 'deep', list: [{ name: 'first' }, { name: 'second' }] },
  name: 'top',
  zero: 0,
  nil: null,
  nested: { 'x-y': 'dashed' },
};

describe('readPath', () => {
  it('reads the whole row for $', () => {
    expect(readPath(row, '$')).toBe(row);
  });

  it('reads dotted paths', () => {
    expect(readPath(row, '$.a.b')).toBe('deep');
    expect(readPath(row, '$.name')).toBe('top');
    expect(readPath(row, '$.nested.x-y')).toBe('dashed');
  });

  it('reads array indices', () => {
    expect(readPath(row, '$.a.list[0].name')).toBe('first');
    expect(readPath(row, '$.a.list[1].name')).toBe('second');
  });

  it('returns undefined for missing paths and non-containers', () => {
    expect(readPath(row, '$.missing')).toBeUndefined();
    expect(readPath(row, '$.a.b.c')).toBeUndefined();
    expect(readPath(row, '$.a.list[5]')).toBeUndefined();
    expect(readPath(row, '$.name.deeper')).toBeUndefined();
    expect(readPath(row, '$.nil.x')).toBeUndefined();
    expect(readPath(row, '$.zero')).toBe(0);
  });

  it('rejects prototype-pollution segments', () => {
    expect(readPath(row, '$.__proto__')).toBeUndefined();
    expect(readPath(row, '$.constructor')).toBeUndefined();
    expect(readPath(row, '$.prototype')).toBeUndefined();
    expect(readPath(row, '$.a.__proto__.polluted')).toBeUndefined();
    expect(readPath({ a: { __proto__: { evil: 1 } } }, '$.a.__proto__.evil')).toBeUndefined();
  });

  it('does not read inherited properties', () => {
    const child = Object.create({ inherited: 'nope' }) as Record<string, unknown>;
    child.own = 'yes';
    expect(readPath(child, '$.inherited')).toBeUndefined();
    expect(readPath(child, '$.own')).toBe('yes');
  });

  it('rejects malformed paths', () => {
    expect(readPath(row, 'a.b')).toBeUndefined();
    expect(readPath(row, '$.a..b')).toBeUndefined();
    expect(readPath(row, '$.a[abc]')).toBeUndefined();
    expect(readPath(row, '$.a[*]')).toBeUndefined();
    expect(readPath(row, '$.')).toBeUndefined();
  });

  it('reads a leading index when present', () => {
    expect(readPath(['a', 'b'], '$[1]')).toBe('b');
  });
});
