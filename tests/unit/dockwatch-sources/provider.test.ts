import { describe, expect, it } from 'vitest';
import { RateLimitedError } from '../../../src/contracts/outbound/dockwatch/provider.js';
import {
  parseSourceDefinition,
  type SourceDefinition,
} from '../../../src/services/dockwatch-sources/definition.js';
import { createCustomSourceProvider, type FetchSpec } from '../../../src/services/dockwatch-sources/provider.js';
import type { MappedRecord } from '../../../src/services/dockwatch-sources/map.js';
import { SandboxBrokenError } from '../../../src/services/dockwatch-sources/processor-results.js';
import type { Label } from '../../../src/services/dockwatch-sources/definition.js';

function def(overrides: Record<string, unknown> = {}): SourceDefinition {
  const r = parseSourceDefinition({
    apiVersion: 'dockwatch.splicedock/v1',
    id: 'my-list',
    title: 'My list',
    fetch: { url: 'https://example.org/feed.txt' },
    parser: { type: 'text' },
    mapping: { kind: 'host', value: '$' },
    ...overrides,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.value;
}

const noSignal = { cursor: null };

describe('createCustomSourceProvider', () => {
  it('fetches, maps and aggregates the happy path', async () => {
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => 'b.example\nA.Example\n',
    });
    expect(provider.source).toBe('custom:my-list');
    const result = await provider.fetchFeed(noSignal);
    expect(result.indicators).toEqual([
      { kind: 'host', value: 'a.example', severity: 'suspicious' },
      { kind: 'host', value: 'b.example', severity: 'suspicious' },
    ]);
    expect(result.assertions).toEqual([]);
    expect(result.retractedAdvisories).toEqual([]);
    expect(result.nextCursor).toBeNull();
    expect(result.full).toBe(true);
  });

  it('passes the fetch spec derived from the definition and the abort signal', async () => {
    let seen: FetchSpec | undefined;
    const controller = new AbortController();
    const provider = createCustomSourceProvider({
      definition: def({
        fetch: {
          url: 'https://example.org/feed.txt',
          secretRef: 'my-token',
          secretHeader: 'X-Api-Key',
          timeoutMs: 5_000,
          maxBytes: 2_048,
        },
      }),
      fetchText: async (spec) => {
        seen = spec;
        return '';
      },
    });
    await provider.fetchFeed({ cursor: null, signal: controller.signal });
    expect(seen).toEqual({
      url: 'https://example.org/feed.txt',
      secretRef: 'my-token',
      secretHeader: 'X-Api-Key',
      timeoutMs: 5_000,
      maxBytes: 2_048,
    });
  });

  it('uses the definition default label when there is no classifier', async () => {
    const provider = createCustomSourceProvider({
      definition: def({ defaultLabel: 'malicious' }),
      fetchText: async () => 'a.example\n',
    });
    const result = await provider.fetchFeed(noSignal);
    expect(result.indicators).toEqual([{ kind: 'host', value: 'a.example', severity: 'malicious' }]);
  });

  it('classifies records and drops throws, non-labels and ignore', async () => {
    const classify = (record: MappedRecord): Label => {
      if (record.value === 'throws.example') throw new Error('boom');
      if (record.value === 'bogus.example') return 'safe' as unknown as Label;
      if (record.value === 'ignore.example') return 'ignore';
      if (record.value === 'bad.example') return 'malicious';
      return 'informational';
    };
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => 'throws.example\nbogus.example\nignore.example\nbad.example\nok.example\n',
      classify,
    });
    const result = await provider.fetchFeed(noSignal);
    expect(result.indicators).toEqual([
      { kind: 'host', value: 'bad.example', severity: 'malicious' },
      { kind: 'host', value: 'ok.example', severity: 'informational' },
    ]);
  });

  it('supports an async classifier', async () => {
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => 'a.example\n',
      classify: async () => 'malicious' as const,
    });
    const result = await provider.fetchFeed(noSignal);
    expect(result.indicators).toEqual([{ kind: 'host', value: 'a.example', severity: 'malicious' }]);
  });

  it('returns an empty snapshot when the feed yields no usable records', async () => {
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => '\n# just a comment\n',
    });
    const result = await provider.fetchFeed(noSignal);
    expect(result.indicators).toEqual([]);
    expect(result.full).toBe(true);
    expect(result.nextCursor).toBeNull();
  });

  it('records a urlTemplate without query string or fragment', async () => {
    const provider = createCustomSourceProvider({
      definition: def({ fetch: { url: 'https://example.org/feed.txt?token=abc#frag' } }),
      fetchText: async () => '',
    });
    const result = await provider.fetchFeed(noSignal);
    expect(result.urlTemplate).toBe('https://example.org/feed.txt');
  });

  it('propagates RateLimitedError unchanged', async () => {
    const err = new RateLimitedError(1_000);
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => {
        throw err;
      },
    });
    await expect(provider.fetchFeed(noSignal)).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('exposes fetch.maxVanishFraction on the provider when configured', () => {
    const withOverride = createCustomSourceProvider({
      definition: def({ fetch: { url: 'https://example.org/feed.txt', maxVanishFraction: 1 } }),
      fetchText: async () => '',
    });
    expect(withOverride.maxVanishFraction).toBe(1);

    const withoutOverride = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => '',
    });
    expect(withoutOverride.maxVanishFraction).toBeUndefined();
  });

  it('fails the whole run when a script broke its sandbox, so the last snapshot stays', async () => {
    const broken = () => { throw new SandboxBrokenError(); };
    const run = (script: { classify?: () => never; process?: () => never }) =>
      createCustomSourceProvider({ definition: def(), fetchText: async () => 'a.example\n', ...script }).fetchFeed(noSignal);
    await expect(run({ classify: broken })).rejects.toBeInstanceOf(SandboxBrokenError);
    await expect(run({ process: broken })).rejects.toBeInstanceOf(SandboxBrokenError);
  });

  it('propagates other fetch errors unchanged', async () => {
    const err = new Error('network down');
    const provider = createCustomSourceProvider({
      definition: def(),
      fetchText: async () => {
        throw err;
      },
    });
    await expect(provider.fetchFeed(noSignal)).rejects.toBe(err);
  });
});
