// Built-in MCP tools for agent-assisted Dockwatch custom source authoring (ADR 0018).
//
// Safety invariants enforced here (cannot be bypassed by the calling agent):
// 1. Profile opt-in: every tool needs an entry in profile.tools that matches it (`*` does).
// 2. No mode promotion & no deactivation: agents can NEVER set mode to `review`/`block` or disable sources.
// 3. No hardcoded secrets: hard secret patterns in definitions or TS code are rejected before save/test.
// 4. SSRF & QuickJS isolation: URLs validated statically + enforced at fetch time; TS runs in QuickJS.
// 5. Safe activation rule:
//    - Brand-new sources or existing `audit` sources may auto-activate strictly in `AUDIT` mode.
//    - Existing `review`/`block` sources are ALWAYS saved as an INACTIVE draft (never auto-activated).

import { isIP } from 'node:net';
import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../../../../../common/logger.js';
import { currentCaller } from '../../../../../common/request/context.js';
import type { CustomSourceSummary, CustomSourcesPort } from '../../../../admin/adapters/fastify/web/types.js';
import { isBlockedAddress } from '../../../../dockwatch-sources/adapters/address-guard.js';
import { createClassifierSandbox, createProcessorSandbox } from '../../../../dockwatch-sources/adapters/sandbox.js';
import { transpileClassifier, transpileProcessor } from '../../../../dockwatch-sources/adapters/transpile.js';
import { parseSourceDefinition, type SourceDefinition } from '../../../../dockwatch-sources/definition.js';
import { createCustomSourceProvider } from '../../../../dockwatch-sources/provider.js';
import { sandboxHints, type SandboxHintRule } from '../../../../dockwatch-sources/sandbox-catalog.js';
import { scanLearnSecrets } from '../../../../skills/learn-secrets.js';
import { registerBuiltinTool, unregisterBuiltinTool, type BuiltinProfileAccess, type BuiltinTool } from './builtin.js';

export const DOCKWATCH_LIST_TOOL = 'dockwatch__list_sources';
export const DOCKWATCH_GET_TOOL = 'dockwatch__get_source';
export const DOCKWATCH_VALIDATE_TOOL = 'dockwatch__validate_source';
export const DOCKWATCH_TEST_TOOL = 'dockwatch__test_source';
export const DOCKWATCH_PROPOSE_TOOL = 'dockwatch__propose_source';

const ALL_TOOLS = [
  DOCKWATCH_LIST_TOOL,
  DOCKWATCH_GET_TOOL,
  DOCKWATCH_VALIDATE_TOOL,
  DOCKWATCH_TEST_TOOL,
  DOCKWATCH_PROPOSE_TOOL,
] as const;

const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_DEF_BYTES = 64 * 1024;
const MAX_SAMPLE_BYTES = 256 * 1024;
const LIVE_TEST_LIMIT_PER_MIN = 5;
const PROPOSE_LIMIT_PER_MIN = 10;
const WINDOW_MS = 60_000;

export type DockwatchAuthoringPort = Pick<CustomSourcesPort, 'list' | 'get' | 'save' | 'activate' | 'test'>;

export interface DockwatchBuiltinOptions {
  readonly now?: () => number;
}

const okJson = (data: unknown): CompatibilityCallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
});

const errJson = (data: unknown): CompatibilityCallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  isError: true,
});

function callerKey(): string {
  const c = currentCaller();
  if (!c) return 'agent:unknown';
  return `agent:${c.profile ?? 'default'}:${c.agent ?? 'unknown'}`;
}

function createRateLimiter(limit: number, now: () => number): (key: string) => boolean {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const t = now();
    const prev = (hits.get(key) ?? []).filter((ts) => t - ts < WINDOW_MS);
    if (prev.length >= limit) {
      hits.set(key, prev);
      return false;
    }
    prev.push(t);
    hits.set(key, prev);
    return true;
  };
}

function checkStaticUrl(raw: string, field: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `${field}: invalid URL`;
  }
  if (u.protocol !== 'https:') return `${field}: only https:// endpoints are allowed`;
  if (u.username !== '' || u.password !== '') return `${field}: embedded credentials are forbidden (use secretRef)`;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    /\.(?:localhost|local|internal|lan|home\.arpa)$/.test(host)
  ) {
    return `${field}: internal hostname is blocked by SSRF guard`;
  }
  if (isIP(host) !== 0 && isBlockedAddress(host)) {
    return `${field}: private, loopback, or metadata IP address is blocked by SSRF guard`;
  }
  if (isIP(host) === 0 && !host.includes('.')) {
    return `${field}: single-label internal hostname is blocked by SSRF guard`;
  }
  return null;
}

type StaticCheckResult =
  | { readonly ok: true; readonly definition: SourceDefinition }
  | { readonly ok: false; readonly errors: readonly string[] };

function staticCheckDefinition(raw: unknown): StaticCheckResult {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['definition: must be a JSON object matching dockwatch.splicedock/v1'] };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return { ok: false, errors: ['definition: not JSON-serialisable'] };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_DEF_BYTES) {
    return { ok: false, errors: [`definition: exceeds ${MAX_DEF_BYTES} byte cap`] };
  }

  const parsed = parseSourceDefinition(raw);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  const def = parsed.value;
  const errors: string[] = [];

  const urlErr = checkStaticUrl(def.fetch.url, 'fetch.url');
  if (urlErr) errors.push(urlErr);
  if (def.fetch.signature) {
    const sigUrlErr = checkStaticUrl(def.fetch.signature.url, 'fetch.signature.url');
    if (sigUrlErr) errors.push(sigUrlErr);
  }

  // Screen definition JSON and TS code for hardcoded secrets (never echoing matched text).
  const enc = new TextEncoder();
  const filesToScan = [{ path: 'definition.json', bytes: enc.encode(serialized) }];
  if (def.process) filesToScan.push({ path: 'process.ts', bytes: enc.encode(def.process.source) });
  if (def.classify) filesToScan.push({ path: 'classify.ts', bytes: enc.encode(def.classify.source) });
  const secretScan = scanLearnSecrets(filesToScan);
  for (const hit of secretScan.hard) {
    errors.push(`secret refused (${hit.ruleId}) in ${hit.file}:${hit.line} — use fetch.secretRef instead`);
  }

  if (def.process) {
    const tr = transpileProcessor(def.process.source);
    if (!tr.ok) errors.push(`process.source: ${tr.error}`);
  }
  if (def.classify) {
    const tr = transpileClassifier(def.classify.source);
    if (!tr.ok) errors.push(`classify.source: ${tr.error}`);
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, definition: def };
}

async function runOfflineSampleTest(def: SourceDefinition, sample: string) {
  let clsSandbox: Awaited<ReturnType<typeof createClassifierSandbox>> | undefined;
  let procSandbox: Awaited<ReturnType<typeof createProcessorSandbox>> | undefined;
  try {
    if (def.process) {
      const tr = transpileProcessor(def.process.source);
      if (!tr.ok) return { ok: false as const, error: `process: ${tr.error}` };
      procSandbox = await createProcessorSandbox(tr.js);
    }
    if (def.classify) {
      const tr = transpileClassifier(def.classify.source);
      if (!tr.ok) return { ok: false as const, error: `classify: ${tr.error}` };
      clsSandbox = await createClassifierSandbox(tr.js);
    }
    const provider = createCustomSourceProvider({
      definition: def,
      fetchText: async () => sample,
      ...(clsSandbox ? { classify: (r) => clsSandbox!.classify(r) } : {}),
      ...(procSandbox ? { process: (r) => procSandbox!.process(r) } : {}),
    });
    const res = await provider.fetchFeed({ cursor: null, signal: AbortSignal.timeout(15_000) });
    const labels: Record<string, number> = {};
    for (const ind of res.indicators) labels[ind.severity] = (labels[ind.severity] ?? 0) + 1;
    return {
      ok: true as const,
      mode: 'offline-sample' as const,
      indicators: res.indicators.length,
      labels,
      sample: res.indicators.slice(0, 10).map((i) => ({ kind: i.kind, value: i.value, label: i.severity })),
    };
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : 'offline test failed' };
  } finally {
    clsSandbox?.dispose();
    procSandbox?.dispose();
  }
}

interface SandboxWarning {
  readonly field: 'process.source' | 'classify.source';
  readonly line: number;
  readonly rule: SandboxHintRule;
  readonly message: string;
}

const MAX_WARNINGS = 20;

/** Advisory hints from the editor's sandbox catalog; fixed messages and line numbers only, never source text. */
function sandboxWarnings(def: SourceDefinition): SandboxWarning[] {
  const out: SandboxWarning[] = [];
  const scan = (field: SandboxWarning['field'], source: string): void => {
    for (const h of sandboxHints(source)) {
      const line = source.slice(0, h.from).split('\n').length;
      out.push({ field, line, rule: h.rule, message: h.message });
    }
  };
  if (def.process) scan('process.source', def.process.source);
  if (def.classify) scan('classify.source', def.classify.source);
  return out.slice(0, MAX_WARNINGS);
}

const SANDBOX_NOTE =
  ' process()/classify() run synchronously in QuickJS with ECMAScript plus URL, TextEncoder/TextDecoder, atob/btoa and dw.* helpers'
  + ' (dw.host, dw.pkg, dw.refang, dw.isIP, dw.str, dw.list); no fetch, timers, Buffer, import or async.'
  + ' Full list: skill splicedock/dockwatch-authoring, sandbox.md.';

/** Without the card of a built-in source: it names skills that the profile of the caller may not see. */
function forAgent({ featured, ...source }: CustomSourceSummary): object {
  return featured === undefined ? source : { ...source, builtIn: true };
}

function allowedFor(name: string): (access: BuiltinProfileAccess) => boolean {
  return (access) => access.isToolAllowed(name);
}

const LIST_DEF: Tool = {
  name: DOCKWATCH_LIST_TOOL,
  description:
    'List Dockwatch custom threat sources with their active/latest version, enforcement mode (audit/review/block), and snapshot freshness. Never exposes secrets.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
};

const GET_DEF: Tool = {
  name: DOCKWATCH_GET_TOOL,
  description:
    'Get the full dockwatch.splicedock/v1 definition, version history, and enforcement mode of one custom Dockwatch threat source. Never exposes secret values.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: {
      id: { type: 'string', description: 'Source id without the custom: prefix (e.g. "certpl-domains").' },
    },
  },
};

const VALIDATE_DEF: Tool = {
  name: DOCKWATCH_VALIDATE_TOOL,
  description:
    'Statically validate a dockwatch.splicedock/v1 custom threat source definition (Zod schema, SSRF URL rules, hardcoded-secret refusal, and TS process()/classify() compilation). Makes no network requests. Also returns advisory `warnings` (missing globals, non-deterministic calls, async) with line numbers.' + SANDBOX_NOTE,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['definition'],
    properties: {
      definition: { type: 'object', description: 'Complete dockwatch.splicedock/v1 source definition JSON.' },
    },
  },
};

const TEST_DEF: Tool = {
  name: DOCKWATCH_TEST_TOOL,
  description:
    'Dry-run a dockwatch.splicedock/v1 custom threat source through the parser and QuickJS sandbox. Provide `sample` for an offline dry-run, or omit `sample` for a rate-limited (5/min) live SSRF-guarded fetch (returns indicator counts and label summaries only).' + SANDBOX_NOTE,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['definition'],
    properties: {
      definition: { type: 'object', description: 'Complete dockwatch.splicedock/v1 source definition JSON.' },
      sample: { type: 'string', description: 'Optional raw response payload for offline dry-run testing (max 256 KiB).' },
    },
  },
};

const PROPOSE_DEF: Tool = {
  name: DOCKWATCH_PROPOSE_TOOL,
  description:
    'Save a validated dockwatch.splicedock/v1 custom threat source safely. Brand-new sources or existing AUDIT sources auto-activate strictly in AUDIT mode (log-only). Existing REVIEW or BLOCK sources are saved strictly as an INACTIVE draft so enforced feeds are never silently altered. Hardcoded secrets and mode escalation are refused.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['definition'],
    properties: {
      definition: { type: 'object', description: 'Complete dockwatch.splicedock/v1 source definition JSON.' },
      activateInAudit: {
        type: 'boolean',
        description:
          'When true (default), auto-activates brand-new sources or existing AUDIT sources in AUDIT mode. Ignored (always false) for existing REVIEW/BLOCK sources.',
      },
    },
  },
};

export function unregisterDockwatchBuiltinTools(): void {
  for (const name of ALL_TOOLS) unregisterBuiltinTool(name);
}

export function registerDockwatchBuiltinTools(
  port: DockwatchAuthoringPort | undefined,
  options: DockwatchBuiltinOptions = {},
): void {
  unregisterDockwatchBuiltinTools();
  if (!port) return;

  const now = options.now ?? Date.now;
  const allowLiveTest = createRateLimiter(LIVE_TEST_LIMIT_PER_MIN, now);
  const allowPropose = createRateLimiter(PROPOSE_LIMIT_PER_MIN, now);

  const listTool: BuiltinTool = {
    def: LIST_DEF,
    listPosition: 'tail',
    availableFor: allowedFor(DOCKWATCH_LIST_TOOL),
    async call() {
      return okJson({ sources: (await port.list()).map(forAgent) });
    },
  };

  const getTool: BuiltinTool = {
    def: GET_DEF,
    listPosition: 'tail',
    availableFor: allowedFor(DOCKWATCH_GET_TOOL),
    async call(args) {
      const id = typeof args['id'] === 'string' ? args['id'].trim() : '';
      if (!SOURCE_ID_RE.test(id)) return errJson({ error: 'invalid_id', message: 'Invalid source id' });
      const detail = await port.get(id);
      if (!detail) return errJson({ error: 'not_found', message: `Source "${id}" not found` });
      return okJson(forAgent(detail));
    },
  };

  const validateTool: BuiltinTool = {
    def: VALIDATE_DEF,
    listPosition: 'tail',
    availableFor: allowedFor(DOCKWATCH_VALIDATE_TOOL),
    async call(args) {
      const check = staticCheckDefinition(args['definition']);
      if (!check.ok) return errJson({ ok: false, errors: check.errors });
      return okJson({
        ok: true,
        id: check.definition.id,
        category: check.definition.category ?? null,
        parser: check.definition.parser.type,
        processorMode: check.definition.process ? 'process' : check.definition.classify ? 'classify' : 'mapping',
        warnings: sandboxWarnings(check.definition),
      });
    },
  };

  const testTool: BuiltinTool = {
    def: TEST_DEF,
    listPosition: 'tail',
    availableFor: allowedFor(DOCKWATCH_TEST_TOOL),
    async call(args) {
      const check = staticCheckDefinition(args['definition']);
      if (!check.ok) return errJson({ ok: false, errors: check.errors });

      const sampleArg = args['sample'];
      if (sampleArg !== undefined) {
        if (typeof sampleArg !== 'string') {
          return errJson({ ok: false, error: 'sample must be a string' });
        }
        if (Buffer.byteLength(sampleArg, 'utf8') > MAX_SAMPLE_BYTES) {
          return errJson({ ok: false, error: `sample exceeds ${MAX_SAMPLE_BYTES} byte cap` });
        }
        const res = await runOfflineSampleTest(check.definition, sampleArg);
        return res.ok ? okJson(res) : errJson(res);
      }

      if (!allowLiveTest(callerKey())) {
        return errJson({ ok: false, error: 'rate_limited', message: `Live dry-run limit (${LIVE_TEST_LIMIT_PER_MIN}/min) exceeded` });
      }
      const res = await port.test(check.definition);
      return res.ok ? okJson({ mode: 'live-fetch', ...res }) : errJson({ ok: false, error: res.error });
    },
  };

  const proposeTool: BuiltinTool = {
    def: PROPOSE_DEF,
    listPosition: 'tail',
    // A new source is fetched from now on, and its address could carry something away.
    changes: true,
    availableFor: allowedFor(DOCKWATCH_PROPOSE_TOOL),
    async call(args) {
      const actor = callerKey();
      if (!allowPropose(actor)) {
        return errJson({ ok: false, error: 'rate_limited', message: `Proposal limit (${PROPOSE_LIMIT_PER_MIN}/min) exceeded` });
      }
      const check = staticCheckDefinition(args['definition']);
      if (!check.ok) return errJson({ ok: false, errors: check.errors });

      const def = check.definition;
      const activateInAudit = args['activateInAudit'] !== false;
      const existing = await port.get(def.id);

      const saved = await port.save(def, actor);
      if (!saved.ok) return errJson({ ok: false, errors: saved.errors });

      const canAutoActivate = activateInAudit && (!existing || existing.mode === 'audit');
      let activated = false;
      if (canAutoActivate) {
        activated = await port.activate(saved.id, saved.version, actor);
      }

      const effectiveMode = existing?.mode ?? 'audit';
      logger.info('Dockwatch source proposed via MCP', {
        actor,
        id: saved.id,
        version: saved.version,
        mode: effectiveMode,
        activated,
      });

      if (existing && existing.mode !== 'audit') {
        return okJson({
          ok: true,
          id: saved.id,
          version: saved.version,
          mode: existing.mode,
          activated: false,
          reason: 'existing_enforced_source_kept_as_inactive_draft',
          safetyNote: `Saved as an INACTIVE draft (#${saved.version}) because "${saved.id}" is enforced (${existing.mode}). An operator can read it with View #${saved.version} and activate it in the Admin UI (/admin/dockwatch?tab=sources).`,
        });
      }

      return okJson({
        ok: true,
        id: saved.id,
        version: saved.version,
        mode: 'audit',
        activated,
        safetyNote: activated
          ? `Saved and activated version #${saved.version} in AUDIT mode (log-only). Operator must review and promote to REVIEW/BLOCK in Admin UI (/admin/dockwatch?tab=sources).`
          : `Saved inactive draft #${saved.version} in AUDIT mode. Activate in Admin UI (/admin/dockwatch?tab=sources).`,
      });
    },
  };

  registerBuiltinTool(listTool);
  registerBuiltinTool(getTool);
  registerBuiltinTool(validateTool);
  registerBuiltinTool(testTool);
  registerBuiltinTool(proposeTool);
}
