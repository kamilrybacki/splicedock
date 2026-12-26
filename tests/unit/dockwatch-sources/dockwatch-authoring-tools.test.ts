import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DOCKWATCH_AUTHORING_SKILL_URI,
  createBundledSkillSource,
} from '../../../src/services/skills/adapters/bundled/dockwatch-authoring.js';
import { SkillRegistry } from '../../../src/services/skills/registry.js';
import { createCompositeSkillSource } from '../../../src/services/skills/composite.js';
import {
  DOCKWATCH_GET_TOOL,
  DOCKWATCH_LIST_TOOL,
  DOCKWATCH_PROPOSE_TOOL,
  DOCKWATCH_TEST_TOOL,
  DOCKWATCH_VALIDATE_TOOL,
  registerDockwatchBuiltinTools,
  unregisterDockwatchBuiltinTools,
  type DockwatchAuthoringPort,
} from '../../../src/services/mcp/adapters/express/tools/dockwatch-builtin.js';
import { builtinTool } from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import { renderDockwatchAuthoringBanner } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-authoring-banner.js';
import { renderCustomSourcesSection } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-sources.js';
import { mergeStarterPackSources } from '../../../src/services/dockwatch-sources/starter-pack.js';
import { jsonOf } from '../../helpers/content.js';
import {
  SANDBOX_ADDITIONS,
  SANDBOX_HELPERS,
  SANDBOX_LIMITS,
  SANDBOX_MISSING,
} from '../../../src/services/dockwatch-sources/sandbox-catalog.js';

function validDef(over: Record<string, unknown> = {}) {
  return {
    apiVersion: 'dockwatch.splicedock/v1',
    id: 'my-osint-api',
    title: 'My OSINT API',
    category: 'api',
    fetch: {
      url: 'https://intel.example.org/v1/items',
      secretRef: 'intel-api-key',
      secretHeader: 'Authorization',
      intervalMs: 3_600_000,
      maxAgeMs: 86_400_000,
      timeoutMs: 15_000,
      maxBytes: 5 * 1024 * 1024,
    },
    parser: { type: 'json', path: '$.items' },
    defaultLabel: 'malicious',
    process: {
      language: 'ts',
      source:
        'export function process(row: any) { if (!row || !row.host) return []; return [{ kind: "host", value: String(row.host), label: "malicious" }]; }',
    },
    ...over,
  };
}

function makePort(over: Partial<DockwatchAuthoringPort> = {}): DockwatchAuthoringPort {
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async () => undefined),
    save: vi.fn(async (def: unknown) => ({
      ok: true as const,
      id: (def as { id: string }).id,
      version: 1,
    })),
    activate: vi.fn(async () => true),
    test: vi.fn(async () => ({
      ok: true as const,
      indicators: 2,
      labels: { malicious: 2 },
      sample: [{ kind: 'host' as const, label: 'malicious' }],
    })),
    ...over,
  };
}

describe('bundled dockwatch-authoring skill', () => {
  it('serves SKILL.md, sources.md, and policies.md under skill://splicedock/dockwatch-authoring/', async () => {
    const source = createCompositeSkillSource([
      { namespace: 'splicedock', source: createBundledSkillSource(), label: 'bundled:splicedock' },
    ]);
    const registry = await SkillRegistry.create({
      source,
      maxFiles: 64,
      maxTotalBytes: 1024 * 1024,
      ttlMs: 60_000,
    });
    const list = registry.list(['splicedock/**']);
    expect(list.skills.map((s) => s.uri)).toContain(DOCKWATCH_AUTHORING_SKILL_URI);

    const skillMd = new TextDecoder().decode(
      (await registry.readFile(DOCKWATCH_AUTHORING_SKILL_URI, 'SKILL.md', ['splicedock/**'])).bytes,
    );
    expect(skillMd).toContain('dockwatch__propose_source');
    expect(skillMd).toContain('AUDIT');

    const sourcesMd = new TextDecoder().decode(
      (await registry.readFile(DOCKWATCH_AUTHORING_SKILL_URI, 'sources.md', ['splicedock/**'])).bytes,
    );
    expect(sourcesMd).toContain('dockwatch.splicedock/v1');

    const policiesMd = new TextDecoder().decode(
      (await registry.readFile(DOCKWATCH_AUTHORING_SKILL_URI, 'policies.md', ['splicedock/**'])).bytes,
    );
    expect(policiesMd).toContain('MCP Guard');
  });

  it('documents the sandbox library from the same catalog the editor uses (sandbox.md)', async () => {
    const source = createBundledSkillSource();
    const read = async (file: string) =>
      new TextDecoder().decode(await source.readFile('dockwatch-authoring', file));
    const sandboxMd = await read('sandbox.md');
    for (const h of SANDBOX_HELPERS) expect(sandboxMd).toContain(h.signature);
    for (const g of SANDBOX_ADDITIONS) expect(sandboxMd).toContain(`\`${g}\``);
    for (const g of SANDBOX_MISSING) expect(sandboxMd).toContain(`\`${g}\``);
    expect(sandboxMd).toContain(String(SANDBOX_LIMITS.perRecordMs));
    expect(sandboxMd).toMatch(/async/);
    expect(sandboxMd).toContain('Date.now()');

    const skillMd = await read('SKILL.md');
    expect(skillMd).toContain('sandbox.md');
    const sourcesMd = await read('sources.md');
    expect(sourcesMd).not.toContain('or globals');
    expect(sourcesMd).toContain('dw.host');
  });
});

describe('dockwatch__* built-in MCP authoring tools', () => {
  afterEach(() => {
    unregisterDockwatchBuiltinTools();
  });

  it('gates visibility via profile tools allowlist (isToolAllowed)', () => {
    registerDockwatchBuiltinTools(makePort());
    const tool = builtinTool(DOCKWATCH_PROPOSE_TOOL)!;
    expect(tool).toBeDefined();
    expect(
      tool.availableFor({
        isToolAllowed: (name) => name.startsWith('dockwatch__'),
        hasSkills: false,
        skillImport: false,
        skillLearn: false,
      }),
    ).toBe(true);
    expect(
      tool.availableFor({
        isToolAllowed: () => false,
        hasSkills: true,
        skillImport: true,
        skillLearn: true,
      }),
    ).toBe(false);
  });

  it('validates schema, blocks SSRF metadata IPs, and refuses hardcoded secrets', async () => {
    registerDockwatchBuiltinTools(makePort());
    const validate = builtinTool(DOCKWATCH_VALIDATE_TOOL)!;

    const okRes = await validate.call({ definition: validDef() }, {});
    expect(okRes.isError).toBeUndefined();
    expect(jsonOf(okRes)).toMatchObject({ ok: true, id: 'my-osint-api', processorMode: 'process' });

    const ssrfRes = await validate.call(
      { definition: validDef({ fetch: { ...validDef().fetch, url: 'https://169.254.169.254/latest/meta-data/' } }) },
      {},
    );
    expect(ssrfRes.isError).toBe(true);
    expect(JSON.stringify(jsonOf(ssrfRes))).toContain('SSRF');

    const secretRes = await validate.call(
      {
        definition: validDef({
          process: {
            language: 'ts',
            source: 'const api_key = "ghp_1234567890abcdef1234567890abcdef1234"; export function process() { return []; }',
          },
        }),
      },
      {},
    );
    expect(secretRes.isError).toBe(true);
    const body = JSON.stringify(jsonOf(secretRes));
    expect(body).toContain('secret refused');
    expect(body).not.toContain('ghp_1234567890');
  });

  it('returns advisory sandbox warnings (fixed text, line numbers, no source echo)', async () => {
    registerDockwatchBuiltinTools(makePort());
    const validate = builtinTool(DOCKWATCH_VALIDATE_TOOL)!;

    const clean = await validate.call({ definition: validDef() }, {});
    expect(jsonOf(clean)).toMatchObject({ ok: true, warnings: [] });

    const risky = await validate.call(
      {
        definition: validDef({
          process: {
            language: 'ts',
            source: [
              'export function process(row: any) {',
              '  const t = Date.now();',
              '  const b = Buffer.from(String(row.host));',
              '  return [{ kind: "host", value: String(row.host), label: "malicious" }];',
              '}',
            ].join('\n'),
          },
        }),
      },
      {},
    );
    expect(risky.isError).toBeUndefined();
    const body = jsonOf(risky) as { ok: boolean; warnings: Array<{ field: string; line: number; rule: string; message: string }> };
    expect(body.ok).toBe(true);
    expect(body.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'process.source', line: 2, rule: 'nondeterministic' }),
        expect.objectContaining({ field: 'process.source', line: 3, rule: 'missing-global' }),
      ]),
    );
    expect(JSON.stringify(body)).not.toContain('row.host');
  });

  it('runs dw.* helpers in the offline dry-run and names them in the tool descriptions', async () => {
    registerDockwatchBuiltinTools(makePort());
    const testTool = builtinTool(DOCKWATCH_TEST_TOOL)!;
    const res = await testTool.call(
      {
        definition: validDef({
          process: {
            language: 'ts',
            source:
              "export function process(row: any) { const h = dw.host(row.url); return h ? [{ kind: 'host', value: h, label: 'malicious' }] : []; }",
          },
        }),
        sample: JSON.stringify({ items: [{ url: 'hxxps://evil[.]example/payload' }, { url: 'junk' }] }),
      },
      {},
    );
    expect(jsonOf(res)).toMatchObject({ ok: true, indicators: 1, sample: [{ kind: 'host', value: 'evil.example' }] });

    for (const name of [DOCKWATCH_VALIDATE_TOOL, DOCKWATCH_TEST_TOOL]) {
      expect(builtinTool(name)!.def.description).toContain('dw.host');
    }
  });

  it('does not tell an agent why a live fetch failed', async () => {
    const port = makePort({ test: vi.fn(async () => ({ ok: false as const, error: 'Source test failed', reason: 'no connection (ENOTFOUND)' })) });
    registerDockwatchBuiltinTools(port, {});
    const res = await builtinTool(DOCKWATCH_TEST_TOOL)!.call({ definition: validDef() }, {});
    expect(res.isError).toBe(true);
    expect(jsonOf(res)).toEqual({ ok: false, error: 'Source test failed' });
  });

  it('runs offline sample dry-run in QuickJS sandbox and rate-limits live fetches', async () => {
    let clock = 1_000_000;
    const port = makePort();
    registerDockwatchBuiltinTools(port, { now: () => clock });
    const testTool = builtinTool(DOCKWATCH_TEST_TOOL)!;

    const offline = await testTool.call(
      {
        definition: validDef(),
        sample: JSON.stringify({ items: [{ host: 'evil.example' }, { host: 'bad2.example' }] }),
      },
      {},
    );
    expect(offline.isError).toBeUndefined();
    expect(jsonOf(offline)).toMatchObject({
      ok: true,
      mode: 'offline-sample',
      indicators: 2,
      labels: { malicious: 2 },
    });
    expect(port.test).not.toHaveBeenCalled();

    // Live fetches are rate-limited to 5/min per caller
    for (let i = 0; i < 5; i += 1) {
      const r = await testTool.call({ definition: validDef() }, {});
      expect(r.isError).toBeUndefined();
    }
    const sixth = await testTool.call({ definition: validDef() }, {});
    expect(sixth.isError).toBe(true);
    expect(jsonOf(sixth)).toMatchObject({ ok: false, error: 'rate_limited' });

    clock += 61_000;
    const afterWindow = await testTool.call({ definition: validDef() }, {});
    expect(afterWindow.isError).toBeUndefined();
  });

  it('propose_source auto-activates new and AUDIT sources in AUDIT, but keeps REVIEW/BLOCK updates as inactive drafts', async () => {
    // 1. Brand-new source -> auto-activated in AUDIT
    const newPort = makePort({ get: vi.fn(async () => undefined) });
    registerDockwatchBuiltinTools(newPort);
    const proposeNew = builtinTool(DOCKWATCH_PROPOSE_TOOL)!;
    const rNew = await proposeNew.call({ definition: validDef() }, {});
    expect(rNew.isError).toBeUndefined();
    expect(jsonOf(rNew)).toMatchObject({ ok: true, id: 'my-osint-api', version: 1, mode: 'audit', activated: true });
    expect(newPort.activate).toHaveBeenCalledWith('my-osint-api', 1, expect.stringMatching(/^agent:/));

    // 2. Existing BLOCK source -> saved strictly as INACTIVE draft (activate MUST NOT be called)
    const enforcedPort = makePort({
      get: vi.fn(async () => ({
        id: 'my-osint-api',
        name: 'My OSINT API',
        activeVersion: 1,
        latestVersion: 1,
        mode: 'block' as const,
        updatedAt: 1000,
        definitionVersion: 1,
        versions: [{ version: 1, author: 'operator', createdAt: 1000 }],
        definition: validDef(),
      })),
      save: vi.fn(async () => ({ ok: true as const, id: 'my-osint-api', version: 2 })),
    });
    registerDockwatchBuiltinTools(enforcedPort);
    const proposeEnforced = builtinTool(DOCKWATCH_PROPOSE_TOOL)!;
    const rEnforced = await proposeEnforced.call({ definition: validDef(), activateInAudit: true }, {});
    expect(rEnforced.isError).toBeUndefined();
    expect(jsonOf(rEnforced)).toMatchObject({
      ok: true,
      id: 'my-osint-api',
      version: 2,
      mode: 'block',
      activated: false,
      reason: 'existing_enforced_source_kept_as_inactive_draft',
    });
    expect(enforcedPort.activate).not.toHaveBeenCalled();

    // 3. List & Get tools work cleanly
    const listTool = builtinTool(DOCKWATCH_LIST_TOOL)!;
    const getTool = builtinTool(DOCKWATCH_GET_TOOL)!;
    expect((await listTool.call({}, {})).isError).toBeUndefined();
    expect((await getTool.call({ id: 'my-osint-api' }, {})).isError).toBeUndefined();
  });

  it('shows a built-in source without the skills that mention something on it', async () => {
    const source = { id: 'miswires', name: 'Miswires', activeVersion: 1, latestVersion: 1, mode: 'audit' as const, updatedAt: 1 };
    const miswires = {
      ...source,
      featured: { about: 'x', note: 'y', homepage: 'https://miswires.fyi', mentions: [{ skill: 'finance/secret-plan', value: 'npm:evil-mcp', label: 'suspicious' }] },
    };
    registerDockwatchBuiltinTools(makePort({
      list: vi.fn(async () => [miswires]),
      get: vi.fn(async () => ({ ...miswires, versions: [], definitionVersion: 1, definition: { id: 'miswires' } })),
    }));
    const listed = await builtinTool(DOCKWATCH_LIST_TOOL)!.call({}, {});
    expect(jsonOf(listed)).toEqual({ sources: [{ ...source, builtIn: true }] });
    const detail = await builtinTool(DOCKWATCH_GET_TOOL)!.call({ id: 'miswires' }, {});
    expect(jsonOf(detail)).toEqual({ ...source, builtIn: true, versions: [], definitionVersion: 1, definition: { id: 'miswires' } });
  });
});

describe('Dockwatch agent-authoring UI banners', () => {
  it('renders bundled skill reference and copyable prompt for all 4 sections', () => {
    for (const sec of ['sources', 'mcp-guard', 'skill-scan', 'codemode-judge'] as const) {
      const html = renderDockwatchAuthoringBanner(sec);
      expect(html).toContain(DOCKWATCH_AUTHORING_SKILL_URI);
      expect(html).toContain('data-dw-copy-prompt');
      expect(html).not.toContain('<script>');
    }
    const sourcesHtml = renderCustomSourcesSection({ sources: [] });
    expect(sourcesHtml).toContain('dockwatch__propose_source');
    expect(sourcesHtml).toContain(DOCKWATCH_AUTHORING_SKILL_URI);
    expect(sourcesHtml).not.toContain('>CUSTOM<');
  });
});

describe('opt-in Dockwatch starter pack seeding', () => {
  it('returns nothing by default, seeds curated sources when enabled, and lets explicit definitions win', () => {
    expect(mergeStarterPackSources(false, [])).toHaveLength(0);
    const all = mergeStarterPackSources(true, []);
    expect(all.map((s) => s.definition.id)).toEqual(['certpl-domains', 'threatcafe']);
    expect(all.every((s) => s.mode === 'audit' && s.active)).toBe(true);

    const viaEnv = mergeStarterPackSources(false, [], 'certpl-domains');
    expect(viaEnv.map((s) => s.definition.id)).toEqual(['certpl-domains']);

    const override = {
      mode: 'block' as const,
      active: true,
      definition: { ...all[0]!.definition, title: 'Operator override' },
    };
    const merged = mergeStarterPackSources(true, [override]);
    expect(merged).toHaveLength(2);
    expect(merged.find((s) => s.definition.id === 'certpl-domains')?.mode).toBe('block');
  });
});
