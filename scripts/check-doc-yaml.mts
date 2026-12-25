// Validates every YAML example in the user docs against the config schema and loader.
// Run after `npm run docs:build`: npx tsx scripts/check-doc-yaml.mts
// Markdown fences tagged `yaml legacy` must be REJECTED by the loader (pre-3.0 layout).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { builtinCliProfiles } from '../src/builtin-backends.js';
import { ignoredKeys } from '../src/config/ignored-keys.js';
import { validateConfig } from '../src/config/loader.js';

type Obj = Record<string, unknown>;
const root = join(import.meta.dirname, '..');
const KNOWN = new Set(['server', 'tools', 'profiles', 'policy_defaults', 'credential_providers', 'credential_storage', 'observability', 'mcp_guard', 'skills']);

const skeleton = (): Obj => ({
  server: { port: 8788, admin_port: 8789, admin_token_env: 'T', consent: { enabled: false }, cli_whitelist: ['gh', 'kubectl', 'terraform', 'git', '/usr/bin/git'] },
  tools: [
    { type: 'cli_passthrough', name: 'gh', description: 'gh', command: 'gh' },
    { type: 'cli_passthrough', name: 'kubectl', description: 'kubectl', command: 'kubectl' },
    { type: 'cli_passthrough', name: 'terraform', description: 'terraform', command: 'terraform' },
    { type: 'http', name: 'send', namespace: 'pay', description: 'send', url: 'https://pay.example.com/send', method: 'POST' },
    { type: 'mcp_proxy', name: 'vault', service_dns: 'vault.internal', port: 9100, transport: 'streamable_http' },
    { type: 'mcp_proxy', name: 'reports', service_dns: 'reports.internal', port: 9100, transport: 'streamable_http' },
    { type: 'http', name: 'send_email', namespace: 'mail', description: 'mail', method: 'POST', url: 'https://m.example.com/' },
    { type: 'http', name: 'reports_list', namespace: 'reports', description: 'list', method: 'GET', url: 'https://r.example.com/' },
    { type: 'mcp_proxy', name: 'crm', service_dns: 'crm.internal', port: 9100, transport: 'streamable_http' },
  ],
  credential_providers: Object.fromEntries(['github-app', 'vault-token', 'reports-token'].map(n => [n, { type: 'command', command: 'node', args: ['x'] }])),
  profiles: { reader: { tools: ['*'] }, ops: { tools: ['*'] }, default: { tools: ['*'] } },
});

function merge(base: Obj, snippet: Obj): Obj {
  const out: Obj = { ...base };
  for (const [key, value] of Object.entries(snippet)) {
    const prev = out[key];
    if (key === 'tools' && Array.isArray(prev) && Array.isArray(value)) {
      const names = new Set((value as Obj[]).map(t => t.name));
      out[key] = [...(prev as Obj[]).filter(t => !names.has(t.name)), ...value];
    } else if (key === 'cli_whitelist' && Array.isArray(prev) && Array.isArray(value)) {
      out[key] = [...new Set([...prev, ...value])];
    } else if (prev && value && typeof prev === 'object' && typeof value === 'object' && !Array.isArray(prev) && !Array.isArray(value)) {
      out[key] = merge(prev as Obj, value as Obj);
    } else out[key] = value;
  }
  return out;
}

const unescape = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
const blocks: { where: string; text: string; legacy: boolean }[] = [];
const site = join(root, '_site');
for (const f of existsSync(site) ? readdirSync(site).filter(x => x.endsWith('.html')) : []) {
  const html = readFileSync(join(site, f), 'utf8');
  for (const m of html.matchAll(/<figcaption><span>([^<]*)<\/span>.*?<pre><code>([\s\S]*?)<\/code><\/pre>/g)) {
    blocks.push({ where: `${f} [${unescape(m[1] ?? '')}]`, text: unescape(m[2] ?? ''), legacy: /\(before\)|legacy/i.test(m[1] ?? '') });
  }
}
for (const f of ['README.md', 'splicedock.example.yaml', ...readdirSync(join(root, 'docs')).filter(x => x.endsWith('.md')).map(x => `docs/${x}`), ...readdirSync(join(root, 'docs/hardening')).filter(x => x.endsWith('.md')).map(x => `docs/hardening/${x}`)]) {
  const text = readFileSync(join(root, f), 'utf8');
  if (f.endsWith('.yaml')) { blocks.push({ where: f, text, legacy: false }); continue; }
  for (const m of text.matchAll(/```yaml( legacy)?\n([\s\S]*?)```/g)) blocks.push({ where: f, text: m[2] ?? '', legacy: Boolean(m[1]) });
}

let ok = 0, skipped = 0, rejected = 0; const failures: string[] = [];
for (const b of blocks) {
  let parsed: unknown;
  try { parsed = yaml.load(b.text, { schema: yaml.JSON_SCHEMA }); } catch { skipped++; continue; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { skipped++; continue; }
  const keys = Object.keys(parsed as Obj);
  const tools = (parsed as Obj).tools;
  if (!keys.every(k => KNOWN.has(k)) || (Array.isArray(tools) && tools.some(t => typeof t === 'string'))) { skipped++; continue; }
  try {
    const document = merge(skeleton(), parsed as Obj);
    const ignored = ignoredKeys(document, validateConfig(document, {} as never, builtinCliProfiles));
    if (b.legacy) failures.push(`${b.where}: legacy example was ACCEPTED`);
    else if (ignored.length > 0) failures.push(`${b.where}: keys that the gateway ignores: ${ignored.join(', ')}`);
    else ok++;
  } catch (err) {
    if (b.legacy) rejected++; else failures.push(`${b.where}: ${summarize(err)}\n${b.text.split('\n').slice(0, 6).join('\n')}`);
  }
}
console.log(`valid: ${ok}, legacy rejected: ${rejected}, skipped (not config): ${skipped}, failures: ${failures.length}`);
for (const f of failures) console.log('\nFAIL ' + f);
process.exit(failures.length ? 1 : 0);
function summarize(err: unknown): string {
  const issues = (err as { issues?: { path: unknown[]; message: string }[] }).issues;
  return issues ? issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 300) : (err as Error).message.slice(0, 300);
}
