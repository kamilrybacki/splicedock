import { describe, expect, it } from 'vitest';
import {
  LABELS,
  parseSourceDefinition,
  sourceDefinitionSchema,
  sourceId,
  type SourceDefinition,
} from '../../../src/services/dockwatch-sources/definition.js';

const raw = (): Record<string, unknown> => ({
  apiVersion: 'dockwatch.splicedock/v1',
  id: 'my-blocklist',
  title: 'My blocklist',
  fetch: { url: 'https://example.org/feed.json' },
  parser: { type: 'text' },
  mapping: { kind: 'host', value: '$' },
});

function ok(input: unknown): SourceDefinition {
  const r = parseSourceDefinition(input);
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.errors)}`);
  return r.value;
}

describe('source definition schema', () => {
  it('accepts the minimal definition and applies defaults', () => {
    const def = ok(raw());
    expect(def.id).toBe('my-blocklist');
    expect(def.fetch.secretHeader).toBe('Authorization');
    expect(def.fetch.intervalMs).toBe(3_600_000);
    expect(def.fetch.maxAgeMs).toBe(86_400_000);
    expect(def.fetch.timeoutMs).toBe(15_000);
    expect(def.fetch.maxBytes).toBe(5_242_880);
    expect(def.defaultLabel).toBe('suspicious');
    expect(def.mapping?.transform).toBe('none');
    expect(def.fetch.secretRef).toBeUndefined();
    expect(def.classify).toBeUndefined();
  });

  it('accepts a full definition with json path, classifier and attributes', () => {
    const def = ok({
      ...raw(),
      fetch: {
        url: 'https://example.org/feed.json',
        secretRef: 'my_token-1',
        secretHeader: 'X-Api-Key',
        intervalMs: 120_000,
        maxAgeMs: 240_000,
        timeoutMs: 5_000,
        maxBytes: 1_000,
      },
      parser: { type: 'json', path: '$.items' },
      mapping: {
        kind: 'package',
        value: '$.pkg',
        transform: 'url-host',
        externalId: '$.id',
        attributes: { family: '$.family' },
      },
      defaultLabel: 'malicious',
      classify: { language: 'ts', source: 'export function classify(r){ return "malicious"; }' },
    });
    expect(def.fetch.secretRef).toBe('my_token-1');
    expect(def.fetch.secretHeader).toBe('X-Api-Key');
    expect(def.parser).toEqual({ type: 'json', path: '$.items' });
    expect(def.mapping?.kind).toBe('package');
    expect(def.defaultLabel).toBe('malicious');
    expect(def.classify?.language).toBe('ts');
  });

  it('accepts each parser variant', () => {
    expect(ok({ ...raw(), parser: { type: 'jsonl' } }).parser).toEqual({ type: 'jsonl' });
    expect(ok({ ...raw(), parser: { type: 'csv' } }).parser).toEqual({ type: 'csv', delimiter: ',' });
    expect(ok({ ...raw(), parser: { type: 'csv', delimiter: ';' } }).parser).toEqual({ type: 'csv', delimiter: ';' });
    expect(ok({ ...raw(), parser: { type: 'text' } }).parser).toEqual({ type: 'text' });
  });

  it('rejects an http url', () => {
    const r = parseSourceDefinition({ ...raw(), fetch: { url: 'http://example.org/feed' } });
    expect(r.ok).toBe(false);
  });

  it('rejects a url with userinfo', () => {
    const r = parseSourceDefinition({ ...raw(), fetch: { url: 'https://user:pass@example.org/feed' } });
    expect(r.ok).toBe(false);
  });

  it('rejects an unknown key at the top level and nested', () => {
    expect(parseSourceDefinition({ ...raw(), extra: true }).ok).toBe(false);
    expect(parseSourceDefinition({ ...raw(), fetch: { url: 'https://example.org/f', extra: 1 } }).ok).toBe(false);
    expect(parseSourceDefinition({ ...raw(), mapping: { kind: 'host', value: '$', extra: 1 } }).ok).toBe(false);
  });

  it('rejects a bad id', () => {
    expect(parseSourceDefinition({ ...raw(), id: 'My-Blocklist' }).ok).toBe(false);
    expect(parseSourceDefinition({ ...raw(), id: '-leading' }).ok).toBe(false);
    expect(parseSourceDefinition({ ...raw(), id: 'a'.repeat(41) }).ok).toBe(false);
  });

  it('rejects an unknown apiVersion', () => {
    expect(parseSourceDefinition({ ...raw(), apiVersion: 'dockwatch.splicedock/v2' }).ok).toBe(false);
  });

  it('rejects maxAgeMs smaller than intervalMs', () => {
    const r = parseSourceDefinition({
      ...raw(),
      fetch: { url: 'https://example.org/f', intervalMs: 120_000, maxAgeMs: 60_000 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toContain('maxAgeMs');
  });

  it('rejects too many attribute keys', () => {
    const attributes = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, '$.x']));
    expect(parseSourceDefinition({ ...raw(), mapping: { kind: 'host', value: '$', attributes } }).ok).toBe(false);
  });

  it('rejects a classify source that is too large', () => {
    expect(parseSourceDefinition({ ...raw(), classify: { language: 'ts', source: 'x'.repeat(20_001) } }).ok).toBe(false);
  });

  it('never echoes offending values in errors', () => {
    const r = parseSourceDefinition({
      ...raw(),
      id: 'BAD VALUE!',
      title: 'TOP SECRET TITLE',
      fetch: { url: 'http://SECRET-HOST.example/f' },
      parser: { type: 'text' },
      mapping: { kind: 'host', value: '$' },
      extraKey: 'LEAKED',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const text = r.errors.join('\n');
      for (const secret of ['BAD VALUE!', 'TOP SECRET TITLE', 'SECRET-HOST', 'LEAKED']) {
        expect(text).not.toContain(secret);
      }
      expect(r.errors.every(e => typeof e === 'string' && e.length > 0)).toBe(true);
    }
  });

  it('accepts optional fetch.maxVanishFraction in [0, 1] and rejects out-of-range values', () => {
    const valid = ok({
      ...raw(),
      fetch: { url: 'https://example.org/f', maxVanishFraction: 0.75 },
    });
    expect(valid.fetch.maxVanishFraction).toBe(0.75);
    expect(parseSourceDefinition({ ...raw(), fetch: { url: 'https://example.org/f', maxVanishFraction: 1 } }).ok).toBe(true);
    expect(parseSourceDefinition({ ...raw(), fetch: { url: 'https://example.org/f', maxVanishFraction: -0.01 } }).ok).toBe(false);
    expect(parseSourceDefinition({ ...raw(), fetch: { url: 'https://example.org/f', maxVanishFraction: 1.01 } }).ok).toBe(false);
  });

  it('exposes the label set and source id helper', () => {
    expect(LABELS).toEqual(['ignore', 'informational', 'suspicious', 'malicious', 'unknown']);
    expect(sourceId(ok(raw()))).toBe('custom:my-blocklist');
    expect(sourceDefinitionSchema).toBeDefined();
  });
});
