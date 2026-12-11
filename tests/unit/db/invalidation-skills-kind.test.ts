import { describe, expect, it } from 'vitest';
import { encodeInvalidation, parseInvalidation } from '../../../src/services/database/adapters/invalidation/bus.js';

describe('parseInvalidation: skills kind', () => {
  it('accepts the skills kind', () => {
    expect(parseInvalidation(JSON.stringify({ kind: 'skills', origin: 'r1' }))).toEqual({ kind: 'skills', origin: 'r1' });
  });

  it('round-trips through encodeInvalidation', () => {
    const encoded = encodeInvalidation({ kind: 'skills', origin: 'r1' });
    expect(parseInvalidation(encoded)?.kind).toBe('skills');
  });

  it('still rejects unknown kinds', () => {
    expect(parseInvalidation(JSON.stringify({ kind: 'skill', origin: 'r1' }))).toBeNull();
    expect(parseInvalidation(JSON.stringify({ kind: 'everything', origin: 'r1' }))).toBeNull();
  });
});
