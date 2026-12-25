// Bundled read-only SkillSource shipped with SpliceDock.
// Serves first-party authoring guides under the `splicedock/` namespace
// (e.g. `skill://splicedock/dockwatch-authoring/SKILL.md`) with `origin: 'operator'`.

import { createHash } from 'node:crypto';
import {
  SkillNotFoundError,
  type SkillSource,
  type SkillSourceDirEntry,
  type SkillSourceEntry,
} from '../../types.js';
import {
  SANDBOX_ADDITIONS,
  SANDBOX_HELPERS,
  SANDBOX_LIMITS,
  SANDBOX_MISSING,
  SANDBOX_NONDETERMINISTIC,
} from '../../../dockwatch-sources/sandbox-catalog.js';
import { TOOL_AUTHORING_SKILL_SPEC } from './tool-authoring.js';

export const DOCKWATCH_AUTHORING_SKILL_NAME = 'dockwatch-authoring';
export const DOCKWATCH_AUTHORING_SKILL_PATH = `splicedock/${DOCKWATCH_AUTHORING_SKILL_NAME}`;
export const DOCKWATCH_AUTHORING_SKILL_URI = `skill://${DOCKWATCH_AUTHORING_SKILL_PATH}/SKILL.md`;

const SKILL_MD = `---
name: dockwatch-authoring
description: Author, validate, dry-run, and safely propose Dockwatch custom threat sources (ADR 0018) and defense policies (MCP Guard, Skill Scan, Code Mode Judge) using SpliceDock's built-in dockwatch__* MCP tools.
---

# Dockwatch Authoring Guide

Use this skill whenever an operator asks you to add or update:
1. **Custom Threat Sources** (\`dockwatch.splicedock/v1\`) — Static Datasets, APIs, or signed Feeds following the OSINT pipeline.
2. **Defense Policies** — MCP Guard custom rules, Skill Scan detection rules, and Code Mode Judge criteria/limits.

## Built-in MCP Tools (\`dockwatch__*\`)

When your profile grants \`dockwatch__*\`, always follow this exact sequence:

1. **Inspect existing state** — call \`dockwatch__list_sources\` (and \`dockwatch__get_source\` if updating an existing source).
2. **Design & validate statically** — call \`dockwatch__validate_source\` to verify the \`dockwatch.splicedock/v1\` schema, SSRF compliance, TS compilation, and secret hygiene before making any network request.
3. **Dry-run** — call \`dockwatch__test_source\`:
   - Pass \`sample\` first for fast offline testing of your parser + TS \`process(row)\` / \`classify(record)\`.
   - \`dockwatch__validate_source\` also returns advisory \`warnings\` (a global the sandbox lacks, \`Date.now()\`, \`async\`); fix them before proposing.
   - Omit \`sample\` to run a live SSRF-guarded fetch through the QuickJS sandbox (rate-limited to 5/min; returns counts and labels only).
4. **Propose safely** — call \`dockwatch__propose_source\`:
   - **Never** hardcode secrets, tokens, or passwords. Reference credentials exclusively by env name via \`fetch.secretRef\` (resolved from \`SPLICEDOCK_SOURCE_SECRET_<NAME>\`).
   - Brand-new sources (and sources currently in \`audit\`) are auto-activated strictly in **\`AUDIT\`** mode (log-only, never blocking).
   - Existing sources in **\`REVIEW\`** or **\`BLOCK\`** mode are saved strictly as an **inactive draft** so the running enforced version is never silently altered.
   - Only a human operator in Admin UI (\`/admin/dockwatch?tab=sources\`) may promote a source to \`REVIEW\` or \`BLOCK\`, or activate a draft over an enforced source.

## Reference Guides

- Read \`sources.md\` for the complete \`dockwatch.splicedock/v1\` schema, OSINT \`process(row)\` contract, Ed25519 signature pinning, and examples for Static Datasets, APIs, and Feeds.
- Read \`sandbox.md\` before writing \`process\` / \`classify\` code: what the QuickJS sandbox provides (URL, TextEncoder/TextDecoder, atob/btoa and the \`dw.*\` helpers such as \`dw.host\` and \`dw.pkg\`), which globals are missing, and the limits.
- Read \`policies.md\` for authoring MCP Guard rules, Skill Scan regex rules, and Code Mode Judge criteria.
`;

const SOURCES_MD = `# Custom Threat Sources (ADR 0018)

Every custom source follows the 4-stage OSINT pipeline:

\`\`\`
Source (Static Dataset / API / Feed)
  -> Parser (text | csv | json | jsonl)
  -> User TS Processor: process(row) => { kind, value, label }[]
     (or declarative mapping + optional classify(record) => label)
  -> Structured OSINT Contract -> Guard Decision (AUDIT / REVIEW / BLOCK)
\`\`\`

## 1. Integration Categories (\`category\`)

- \`"static-dataset"\`: Periodic HTTPS file snapshot (e.g. plain text domain list, CSV table, JSON array).
- \`"api"\`: Authenticated HTTPS REST endpoint using \`fetch.secretRef\` + \`fetch.secretHeader\`.
- \`"feed"\`: Polling OSINT advisory/IOC stream (JSONL or OSV-like JSON), with optional pinned Ed25519 signature (\`fetch.signature\`).

## 2. Schema (\`apiVersion: "dockwatch.splicedock/v1"\`)

\`\`\`json
{
  "apiVersion": "dockwatch.splicedock/v1",
  "id": "my-osint-source",
  "title": "Human-readable title",
  "category": "api",
  "fetch": {
    "url": "https://intel.example.org/v1/indicators",
    "secretRef": "intel-api-key",
    "secretHeader": "Authorization",
    "intervalMs": 3600000,
    "maxAgeMs": 86400000,
    "timeoutMs": 15000,
    "maxBytes": 16777216
  },
  "parser": { "type": "json", "path": "$.items" },
  "defaultLabel": "malicious",
  "process": {
    "language": "ts",
    "source": "export function process(row: any) { if (!row || row.inactive) return []; return [{ kind: 'host', value: String(row.domain || ''), label: 'malicious' }]; }"
  }
}
\`\`\`

### Hard Constraints & Safety Rules

- \`id\`: \`/^[a-z0-9][a-z0-9-]{0,39}$/\` (stored internally as \`custom:<id>\`).
- \`fetch.url\`: **HTTPS only**, no embedded credentials, no localhost / RFC1918 / link-local / cloud metadata IPs, redirects are refused.
- \`fetch.secretRef\`: \`/^[a-z0-9][a-z0-9_-]{0,39}$/\`. Resolved at runtime from \`SPLICEDOCK_SOURCE_SECRET_<UPPER_SNAKE>\`. Never put real keys in the definition!
- \`fetch.signature\` (optional, Ed25519): \`{ algorithm: "ed25519", url: "https://.../feed.json.sig", keyId: "...", publicKeyPem: "-----BEGIN PUBLIC KEY-----..." }\`.
- \`process\` vs \`mapping\`/\`classify\`:
  - Provide \`process\` **OR** \`mapping\` (optionally with \`classify\`). Do **not** combine \`process\` with \`classify\`.
  - \`process(row)\` runs inside QuickJS: synchronous, no network, no \`import\` / \`require\`. Beyond ECMAScript it gets \`URL\`, \`TextEncoder\` / \`TextDecoder\`, \`atob\` / \`btoa\` and the \`dw.*\` helpers (\`dw.host\`, \`dw.pkg\`, \`dw.refang\`, ...); see \`sandbox.md\`. It returns one indicator, an array of them, or null; each is \`{ kind: "host" | "package", value: string, label: "ignore" | "informational" | "suspicious" | "malicious" | "unknown" }\`.
  - Valid \`host\` values: lowercase hostname or IPv4 (no scheme, port, or path).
  - Valid \`package\` values: \`ecosystem:name\` or \`ecosystem:name@version\` (e.g. \`npm:evil-pkg@1.0.2\`, \`pypi:bad-lib\`).
`;

const code = (s: string): string => `\`${s}\``;

/** Rendered from sandbox-catalog.ts, the list the editor panel and its anti-drift test use. */
const SANDBOX_MD = [
  '# What runs in the Dockwatch sandbox',
  '',
  '`process(row)` and `classify(record)` run in a fresh QuickJS context per source. The same list drives the',
  'Admin UI panel "What runs in the sandbox" (wizard step 3), the editor lint and `dockwatch__validate_source` warnings.',
  '',
  '## Added by SpliceDock',
  '',
  `Besides the ECMAScript built-ins (Array, Map, RegExp, JSON, Date, ...): ${SANDBOX_ADDITIONS.map(code).join(', ')}. \`console\` does nothing.`,
  '',
  '## `dw` helpers (none of them throws)',
  '',
  ...SANDBOX_HELPERS.map((h) => `- ${code(h.signature)}: ${h.description}`),
  '',
  'Example processor:',
  '',
  '```ts',
  'export function process(row: { url?: string }) {',
  '  const h = dw.host(row.url);',
  "  return h ? [{ kind: 'host', value: h, label: 'malicious' }] : [];",
  '}',
  '```',
  '',
  '## Not available',
  '',
  `${SANDBOX_MISSING.map(code).join(', ')}. Using one throws ReferenceError. No \`import\` / \`require\`.`,
  '`async` / `await` and Promises do not work: the job queue never runs, so return values directly.',
  '',
  '## Not deterministic',
  '',
  `${SANDBOX_NONDETERMINISTIC.map(code).join(', ')} run, but give a different answer each time, so the same feed can classify differently. Use values from the row.`,
  '',
  '## Limits (per source)',
  '',
  `- ${SANDBOX_LIMITS.perRecordMs} ms per row, ${SANDBOX_LIMITS.totalMs} ms per run, at most ${SANDBOX_LIMITS.maxRecords} rows`,
  `- ${SANDBOX_LIMITS.memoryBytes / (1024 * 1024)} MiB memory, ${SANDBOX_LIMITS.stackBytes / 1024} KiB stack`,
  `- one row at most ${SANDBOX_LIMITS.maxRecordBytes / 1024} KiB as JSON; one result at most ${SANDBOX_LIMITS.maxResultBytes / 1024} KiB`,
  '',
].join('\n');

const POLICIES_MD = `# Dockwatch Defense Policies Authoring Guide

All runtime defense policies live under **Admin UI → Guard → Protections → Defense Policies** (\`/admin/dockwatch?tab=policies\`).
Agents should prepare validated rule proposals and test cases for operator review; operators apply changes directly in the Admin UI (propagated across replicas within ~5 s).

## 1. MCP Guard Rules

- Guards upstream MCP tool manifests and tool-call arguments against prompt injection, data exfiltration, and command injection.
- When proposing a new custom rule:
  - Keep regexes bounded (avoid catastrophic backtracking like nested \`(.*)+\`).
  - Specify clear \`id\`, \`severity\` (\`low\` / \`medium\` / \`high\` / \`critical\`), and \`pattern\`.
  - Supply at least 2 **positive** payloads (must match) and 2 **negative** benign payloads (must NOT match) so the operator can verify in the built-in **Payload Simulator** before saving.

## 2. Skill Scan Rules

- Scans uploaded, learned, and upstream \`SKILL.md\` bundles for prompt injection, credential harvesting, and covert exfiltration.
- Prefer high-signal patterns with low false-positive rates on documentation markdown.
- Remember: disabling a rule does **not** automatically release skills already held in \`pending_review\`.

## 3. Code Mode Judge

- Evaluates agent-authored \`code_mode__execute\` scripts before execution.
- Rollout discipline: always start new criteria or stricter limits in **\`OBSERVE\`** mode first, review logged verdicts, and switch to **\`ENFORCE\`** only after confirming zero false blocks on normal workflows.
`;

interface BundledSkillSpec {
  readonly path: string;
  readonly name: string;
  readonly description: string;
  readonly files: Readonly<Record<string, string>>;
}

const BUNDLED_SKILLS: readonly BundledSkillSpec[] = [
  {
    path: DOCKWATCH_AUTHORING_SKILL_NAME,
    name: DOCKWATCH_AUTHORING_SKILL_NAME,
    description:
      'Author, validate, dry-run, and safely propose Dockwatch custom threat sources (ADR 0018) and defense policies using SpliceDock built-in dockwatch__* MCP tools.',
    files: {
      'SKILL.md': SKILL_MD,
      'sources.md': SOURCES_MD,
      'sandbox.md': SANDBOX_MD,
      'policies.md': POLICIES_MD,
    },
  },
  TOOL_AUTHORING_SKILL_SPEC,
];

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function createBundledSkillSource(): SkillSource {
  const byPath = new Map<
    string,
    {
      readonly entry: SkillSourceEntry;
      readonly contents: ReadonlyMap<string, Uint8Array>;
    }
  >();

  for (const spec of BUNDLED_SKILLS) {
    const contents = new Map<string, Uint8Array>();
    const files: Array<{ path: string; size: number; digest: string; mimeType: string }> = [];
    for (const [filePath, text] of Object.entries(spec.files)) {
      const bytes = new TextEncoder().encode(text);
      contents.set(filePath, bytes);
      files.push({
        path: filePath,
        size: bytes.byteLength,
        digest: sha256(bytes),
        mimeType: 'text/markdown',
      });
    }
    byPath.set(spec.path, {
      entry: {
        path: spec.path,
        frontmatter: { name: spec.name, description: spec.description },
        files,
        origin: 'operator',
      },
      contents,
    });
  }

  return {
    async scan(): Promise<readonly SkillSourceEntry[]> {
      return [...byPath.values()].map((s) => s.entry);
    },

    async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
      const found = byPath.get(skillPath);
      const bytes = found?.contents.get(filePath);
      if (bytes === undefined) throw new SkillNotFoundError(`${skillPath}/${filePath}`);
      return bytes;
    },

    async listDir(skillPath: string, dirPath: string): Promise<readonly SkillSourceDirEntry[]> {
      const found = byPath.get(skillPath);
      if (!found) throw new SkillNotFoundError(skillPath);
      if (dirPath !== '') return [];
      return [...found.contents.keys()].sort().map((name) => ({ name, kind: 'file' as const, mimeType: 'text/markdown' }));
    },
  };
}
