// ADR 0015 slice 2: 30 calls/hour per profile and 50 open drafts per profile.
// Both are per-process (in-memory); the open-draft ledger counts drafts of
// unknown ownership against every profile so a restart cannot reset the cap.

import { describe, expect, it } from 'vitest';
import { createCallLimiter, createDraftLedger } from '../../../src/services/skills/learn-quota.js';

describe('call limiter', () => {
  it('allows 30 calls per hour per profile, then refuses', () => {
    const now = 0;
    const limiter = createCallLimiter({ max: 30, windowMs: 3_600_000, now: () => now });
    for (let i = 0; i < 30; i += 1) expect(limiter.take('a')).toBe(true);
    expect(limiter.take('a')).toBe(false);
    expect(limiter.take('b')).toBe(true);
  });

  it('frees slots as calls leave the window', () => {
    let now = 0;
    const limiter = createCallLimiter({ max: 2, windowMs: 1000, now: () => now });
    expect(limiter.take('a')).toBe(true);
    now = 500;
    expect(limiter.take('a')).toBe(true);
    expect(limiter.take('a')).toBe(false);
    now = 1001;
    expect(limiter.take('a')).toBe(true);
    expect(limiter.take('a')).toBe(false);
  });

  it('does not count a refused call as a slot twice', () => {
    let now = 0;
    const limiter = createCallLimiter({ max: 1, windowMs: 1000, now: () => now });
    expect(limiter.take('a')).toBe(true);
    for (let i = 0; i < 5; i += 1) expect(limiter.take('a')).toBe(false);
    now = 1001;
    expect(limiter.take('a')).toBe(true);
  });
});

describe('draft ledger', () => {
  it('counts drafts owned by the profile plus drafts of unknown owner', () => {
    const ledger = createDraftLedger();
    ledger.own('one', 'a');
    ledger.own('two', 'b');
    const open = ['one', 'two', 'orphan'];
    expect(ledger.openFor('a', open)).toBe(2); // one + orphan
    expect(ledger.openFor('b', open)).toBe(2); // two + orphan
    expect(ledger.openFor('c', open)).toBe(1); // orphan only
  });

  it('ignores ledger entries whose draft is no longer open', () => {
    const ledger = createDraftLedger();
    ledger.own('gone', 'a');
    expect(ledger.openFor('a', [])).toBe(0);
  });

  it('keeps the first owner of a name', () => {
    const ledger = createDraftLedger();
    ledger.own('one', 'a');
    ledger.own('one', 'b');
    expect(ledger.openFor('b', ['one'])).toBe(0);
    expect(ledger.openFor('a', ['one'])).toBe(1);
  });
});
