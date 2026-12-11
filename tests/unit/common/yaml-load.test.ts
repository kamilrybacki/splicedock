import { describe, it, expect } from 'vitest';
import { loadYamlDocument } from '../../../src/common/yaml-load.js';

describe('loadYamlDocument', () => {
  it('returns undefined for an empty or comment-only source', () => {
    expect(loadYamlDocument('')).toBeUndefined();
    expect(loadYamlDocument('# just a comment')).toBeUndefined();
  });

  it('parses a single document with the JSON schema', () => {
    expect(loadYamlDocument('a: 1\nb: [x, y]')).toEqual({ a: 1, b: ['x', 'y'] });
  });

  it('rejects a multi-document stream', () => {
    expect(() => loadYamlDocument('a: 1\n---\nb: 2')).toThrow(/single document/);
  });

  it('passes the json option through (duplicate keys allowed)', () => {
    expect(loadYamlDocument('a: 1\na: 2', { json: true })).toEqual({ a: 2 });
  });
});
