import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { parseSourceDefinition } from '../../../src/services/dockwatch-sources/definition.js';
import { createCustomSourceProvider } from '../../../src/services/dockwatch-sources/provider.js';
import { compileProcessor } from '../../../src/services/dockwatch-sources/adapters/transpile.js';
import { createGuardedFetchText } from '../../../src/services/dockwatch-sources/adapters/fetcher.js';
import { seedConfiguredCustomSources } from '../../../src/dockwatch-custom-sources.js';
import type { DockwatchSourcesRepository, SourceMode, SourceStateRow, SourceVersionRow } from '../../../src/contracts/outbound/dockwatch-sources.js';
import { renderCustomSourcesSection } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-sources.js';

describe('OSINT contract process(row) sandbox + provider', () => {
  it('runs a threat.cafe-shaped TS processor in QuickJS and emits normalized package indicators', async () => {
    const def = parseSourceDefinition({
      apiVersion: 'dockwatch.splicedock/v1',
      id: 'threatcafe',
      title: 'threat.cafe Signed Feed',
      category: 'feed',
      fetch: { url: 'https://threat.cafe/feed.json' },
      parser: { type: 'json', path: '$.vulnerabilities' },
      defaultLabel: 'malicious',
      process: {
        language: 'ts',
        source: `function process(v: any) {
          if (!v || v.withdrawn || !v.database_specific || v.database_specific.verdict !== 'known_bad') return [];
          const out = [];
          for (const a of (v.affected || [])) {
            const eco = a?.package?.ecosystem;
            const name = a?.package?.name;
            if (!eco || !name) continue;
            const pkg = String(eco).toLowerCase() + ':' + String(name);
            const versions = Array.isArray(a.versions) ? a.versions : [];
            if (versions.length === 0) out.push({ kind: 'package', value: pkg, label: 'malicious' });
            for (const ver of versions) out.push({ kind: 'package', value: pkg + '@' + ver, label: 'malicious' });
          }
          return out;
        }`,
      },
    });
    expect(def.ok).toBe(true);
    if (!def.ok) return;

    const compiled = await compileProcessor(def.value.process!.source);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    try {
      const feedBody = JSON.stringify({
        vulnerabilities: [
          {
            id: 'TC-1',
            database_specific: { verdict: 'known_bad' },
            affected: [{ package: { ecosystem: 'npm', name: 'evil-mcp' }, versions: ['1.0.0', '1.0.1'] }],
          },
          {
            id: 'TC-2',
            withdrawn: '2026-12-01T00:00:00Z',
            database_specific: { verdict: 'known_bad' },
            affected: [{ package: { ecosystem: 'npm', name: 'retracted-pkg' } }],
          },
          {
            id: 'TC-3',
            database_specific: { verdict: 'vulnerable' },
            affected: [{ package: { ecosystem: 'npm', name: 'not-known-bad' } }],
          },
        ],
      });
      const provider = createCustomSourceProvider({
        definition: def.value,
        fetchText: async () => feedBody,
        process: compiled.sandbox.process,
      });
      const res = await provider.fetchFeed({ cursor: null });
      expect(res.indicators.map((i) => `${i.kind}:${i.value}:${i.severity}`)).toEqual([
        'package:npm:evil-mcp@1.0.0:malicious',
        'package:npm:evil-mcp@1.0.1:malicious',
      ]);
    } finally {
      compiled.sandbox.dispose();
    }
  });
});

describe('Ed25519 fetch.signature verification', () => {
  function fakeRequest(responses: Record<string, Buffer>) {
    return ((url: URL, _opts: unknown, cb: (res: IncomingMessage) => void) => {
      const req = new EventEmitter() as EventEmitter & { destroy(): void; end(): void };
      req.destroy = () => undefined;
      req.end = () => undefined;
      queueMicrotask(() => {
        const res = new EventEmitter() as IncomingMessage;
        const body = responses[url.toString()];
        res.statusCode = body ? 200 : 404;
        res.headers = {};
        res.resume = () => res;
        res.destroy = () => res;
        cb(res);
        if (body) res.emit('data', body);
        res.emit('end');
      });
      return req;
    }) as unknown as Parameters<typeof createGuardedFetchText>[0]['request'];
  }

  it('verifies a valid Ed25519 signature over raw feed bytes and rejects tampering', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const payload = Buffer.from('{"vulnerabilities":[]}', 'utf8');
    const sig = sign(null, payload, privateKey).toString('base64');
    const sha256 = createHash('sha256').update(payload).digest('hex');
    const sigDoc = Buffer.from(JSON.stringify({ algorithm: 'Ed25519', key_id: 'k1', sha256, signature_b64: sig }));

    const fetcher = createGuardedFetchText({
      resolveSecret: async () => undefined,
      lookup: ((_h: string, _o: unknown, cb: (err: null, addr: string, fam: number) => void) => cb(null, '93.184.216.34', 4)) as never,
      request: fakeRequest({
        'https://threat.cafe/feed.json': payload,
        'https://threat.cafe/feed.json.sig': sigDoc,
      }),
    });

    const ok = await fetcher({
      url: 'https://threat.cafe/feed.json',
      signature: { algorithm: 'ed25519', url: 'https://threat.cafe/feed.json.sig', keyId: 'k1', publicKeyPem: pem },
      timeoutMs: 5_000,
      maxBytes: 1024 * 1024,
    });
    expect(ok).toBe('{"vulnerabilities":[]}');

    const badFetcher = createGuardedFetchText({
      resolveSecret: async () => undefined,
      lookup: ((_h: string, _o: unknown, cb: (err: null, addr: string, fam: number) => void) => cb(null, '93.184.216.34', 4)) as never,
      request: fakeRequest({
        'https://threat.cafe/feed.json': Buffer.from('{"vulnerabilities":["tampered"]}'),
        'https://threat.cafe/feed.json.sig': sigDoc,
      }),
    });
    await expect(
      badFetcher({
        url: 'https://threat.cafe/feed.json',
        signature: { algorithm: 'ed25519', url: 'https://threat.cafe/feed.json.sig', keyId: 'k1', publicKeyPem: pem },
        timeoutMs: 5_000,
        maxBytes: 1024 * 1024,
      }),
    ).rejects.toThrow('signature');
  });
});

describe('seedConfiguredCustomSources', () => {
  it('seeds missing configured sources once and preserves existing operator state', async () => {
    const states = new Map<string, SourceStateRow>();
    const versions = new Map<string, SourceVersionRow[]>();
    const repo: DockwatchSourcesRepository = {
      getState: async (id) => states.get(id) ?? null,
      listStates: async () => [...states.values()],
      getVersion: async (id, v) => versions.get(id)?.find((r) => r.version === v) ?? null,
      listVersions: async (id) => versions.get(id) ?? [],
      saveVersion: vi.fn(async (id, definitionJson, createdBy, createdAt) => {
        const list = versions.get(id) ?? [];
        const version = list.length + 1;
        list.unshift({ id, version, definitionJson, createdBy, createdAt });
        versions.set(id, list);
        if (!states.has(id)) states.set(id, { id, activeVersion: null, mode: 'audit', updatedAt: createdAt });
        return version;
      }),
      activate: vi.fn(async (id, version, updatedAt) => {
        const cur = states.get(id);
        if (!cur) return false;
        states.set(id, { ...cur, activeVersion: version, updatedAt });
        return true;
      }),
      deactivate: vi.fn(async () => false),
      setMode: vi.fn(async (id, mode: SourceMode, updatedAt) => {
        const cur = states.get(id);
        if (!cur) return false;
        states.set(id, { ...cur, mode, updatedAt });
        return true;
      }),
    };

    const parsed = parseSourceDefinition({
      apiVersion: 'dockwatch.splicedock/v1',
      id: 'certpl-domains',
      title: 'CERT.pl Domains',
      category: 'static-dataset',
      fetch: { url: 'https://hole.cert.pl/domains/v2/domains.txt' },
      parser: { type: 'text' },
      mapping: { kind: 'host', value: '$', transform: 'lowercase' },
      defaultLabel: 'malicious',
    });
    if (!parsed.ok) throw new Error('bad test def');

    expect(await seedConfiguredCustomSources(repo, [{ definition: parsed.value, mode: 'block', active: true }])).toBe(1);
    expect(states.get('certpl-domains')).toMatchObject({ activeVersion: 1, mode: 'block' });

    // Operator later switches mode to review in UI -> restart must NOT overwrite it
    await repo.setMode('certpl-domains', 'review', Date.now());
    expect(await seedConfiguredCustomSources(repo, [{ definition: parsed.value, mode: 'block', active: true }])).toBe(0);
    expect(states.get('certpl-domains')?.mode).toBe('review');
  });
});

describe('Sources & Wizard protocol categories UI', () => {
  it('renders Static Datasets, API, and Feeds categories plus OSINT pipeline banner', () => {
    const html = renderCustomSourcesSection({ sources: [] });
    expect(html).toContain('Static Datasets');
    expect(html).toContain('API');
    expect(html).toContain('Feeds');
    expect(html).toContain('OSINT Pipeline:');
    expect(html).toContain('data-dw-preset="static-dataset"');
    expect(html).toContain('data-dw-preset="api"');
    expect(html).toContain('data-dw-preset="feed"');
  });
});
