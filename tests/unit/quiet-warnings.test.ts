import { expect, it, vi } from 'vitest';
import { quietly } from '../../src/common/quiet-warnings.js';

it('passes on each message once per minute', () => {
  let time = 0;
  const warn = vi.fn();
  const quiet = quietly(warn, () => time);
  quiet('a', { n: 1 });
  quiet('a', { n: 2 });
  quiet('b', { n: 3 });
  time = 60_000;
  quiet('a', { n: 4 });
  expect(warn.mock.calls).toEqual([['a', { n: 1 }], ['b', { n: 3 }], ['a', { n: 4 }]]);
});
