import { describe, expect, it } from 'vitest';
import { withoutNulls } from '../../../src/services/tools/params.js';

describe('withoutNulls', () => {
  it('leaves out null, except for a parameter that can carry it', () => {
    const params = [
      { name: 'id', in: 'path', required: true },
      { name: 'assignee', in: 'body', required: false, format: 'json' },
      { name: 'count', in: 'body', required: false, format: 'number' },
    ] as const;
    expect(withoutNulls([...params], { id: null, assignee: null, count: null, other: null, text: '', zero: 0, no: false }))
      .toEqual({ assignee: null, text: '', zero: 0, no: false });
  });
});
