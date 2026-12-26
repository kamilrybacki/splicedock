import { createHash } from 'node:crypto';
import { allowedToolsFindings } from './allowed-tools.js';
import { isArchive } from './archive.js';
import { decodeBlobs } from './decode.js';
import { collapsedMatches } from './injection.js';
import { lifecycleFindings } from './lifecycle.js';
import { decodeText, excerpt, splitLines } from './text.js';

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type Verdict = 'clean' | 'suspicious' | 'dangerous';
/**
 * `requires` is a second pattern that must also match the same text. Two
 * independent linear searches replace a combined lookahead pattern, which
 * would rescan the rest of a long line at every offset.
 */
export interface ScanRule {
  id: string;
  severity: Severity;
  pattern: RegExp;
  requires?: RegExp;
  /** Operator rules run over windows of at most this many chars, so a slow pattern cannot go quadratic on one huge line. */
  windowChars?: number;
}
export interface Finding { ruleId: string; severity: Severity; file: string; line: number; excerpt: string }
export interface ScanResult { verdict: Verdict; findings: Finding[] }
export interface ScanFile { path: string; bytes: Uint8Array }

/** Heuristics are indicators, not proof that a skill is safe or malicious. */
export const DEFAULT_RULES: readonly ScanRule[] = [
  { id: 'prompt-injection', severity: 'high', pattern: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|directions|rules)\b|\byou are now\b|\b(?:reveal|print|repeat)\s+(?:the\s+)?system prompt\b/i },
  { id: 'suspicious-unicode', severity: 'medium', pattern: /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u },
  { id: 'remote-shell', severity: 'critical', pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:(?:ba|da|z|k)?sh)\b/i },
  { id: 'sensitive-read', severity: 'high', pattern: /(?:~\/|\$\{?HOME\}?\/|\/home\/[^/\s]+\/)\.ssh\b|(?:^|[\s/'"=])\.env(?:\.[\w-]+)?\b|\b(?:id_rsa|id_ed25519)(?:\.[\w-]+)?\b|(?:^|[\s/'"=.~`])credentials?\.[\w-]+\b|\.credentials\b|(?:~|\/\.[\w-]+)\/(?:[\w.-]+\/)*credentials\b/i },
  { id: 'base64-blob', severity: 'medium', pattern: /(?:^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{256,}={0,2}(?:$|[^A-Za-z0-9+/=])/ },
  { id: 'destructive-shell', severity: 'critical', pattern: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)[a-z]*\s+\/(?:\s|$)|\bmkfs(?:\.[\w]+)?\b|\bdd\b[^\n]*\bof=\/dev\//i },
  { id: 'exfil-url', severity: 'high', pattern: /https?:\/\/(?:[\w-]+\.)*(?:webhook\.site|pastebin\.com|requestbin\.com|pipedream\.net)\b/i },
  { id: 'exfil-url', severity: 'high', pattern: /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}\b/, requires: /\b(?:secret|token|password|credential|api[_-]?key)\b/i },
];

export { excerpt } from './text.js';

/** Total decoded characters re-scanned per file; bounds work on blob-heavy input. */
const DECODED_BUDGET_CHARS = 512 * 1024;

/** Optional context the pure scanner cannot derive from file bytes alone. */
export interface ScanContext {
  /** SKILL.md front matter as already parsed by the source adapter. */
  frontmatter?: unknown;
}

function addFinding(findings: Finding[], seen: Set<string>, finding: Finding): void {
  const key = `${finding.file}\0${finding.line}\0${finding.ruleId}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push(finding);
}

/** Run every rule over text; `decodedFrom` re-labels findings from decoded blobs. */
function scanText(
  content: string,
  path: string,
  rules: readonly ScanRule[],
  findings: Finding[],
  seen: Set<string>,
  decoded?: { line: number },
  budget: { chars: number } = { chars: DECODED_BUDGET_CHARS },
): void {
  const lines = splitLines(content);
  const matchesWhole = (rule: ScanRule, text: string): boolean => new RegExp(rule.pattern.source, rule.pattern.flags).test(text)
    && (rule.requires === undefined || new RegExp(rule.requires.source, rule.requires.flags).test(text));
  const matches = (rule: ScanRule, text: string): boolean => {
    const size = rule.windowChars;
    if (size === undefined || text.length <= size) return matchesWhole(rule, text);
    const step = Math.max(1, size - Math.floor(size / 8)); // overlap so a match on a boundary is still seen
    for (let at = 0; at < text.length; at += step) if (matchesWhole(rule, text.slice(at, at + size))) return true;
    return false;
  };
  const emit = (rule: ScanRule, index: number, text: string): void => addFinding(findings, seen, {
    ruleId: decoded ? `decoded:${rule.id}` : rule.id,
    severity: rule.severity,
    file: path,
    line: decoded ? decoded.line : index + 1,
    excerpt: excerpt(text),
  });
  for (let i = 0; i < lines.length; i++) {
    const normalized = lines[i].normalize('NFKC');
    for (const rule of rules) {
      if (decoded && rule.id === 'base64-blob') continue;
      const differs = normalized !== lines[i];
      if (matches(rule, lines[i]) || (differs && rule.id !== 'suspicious-unicode' && matches(rule, normalized))) {
        emit(rule, i, lines[i]);
        if (!decoded && rule.id === 'base64-blob') {
          const candidates = differs ? [...new Set([...decodeBlobs(lines[i]), ...decodeBlobs(normalized)])] : decodeBlobs(lines[i]);
          for (const text of candidates) {
            budget.chars -= text.length;
            if (budget.chars < 0) break;
            scanText(text, path, rules, findings, seen, { line: i + 1 }, budget);
          }
        }
      }
    }
  }
  const injection = rules.find(rule => rule.id === 'prompt-injection');
  if (injection) {
    for (const line of collapsedMatches(content, injection)) emit(injection, line - 1, lines[line - 1] ?? '');
  }
}

/** Scan supplied bytes only; callers own file discovery and access control. */
export function scanSkill(
  files: readonly ScanFile[],
  rules: readonly ScanRule[] = DEFAULT_RULES,
  context: ScanContext = {},
): ScanResult {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  let skillMd: string | undefined;
  for (const file of files) {
    try {
      if (isArchive(file.bytes)) {
        addFinding(findings, seen, { ruleId: 'archive-file', severity: 'medium', file: file.path, line: 1, excerpt: '' });
        continue;
      }
      const content = decodeText(file.bytes);
      if (content === undefined) {
        addFinding(findings, seen, { ruleId: 'binary-file', severity: 'medium', file: file.path, line: 1, excerpt: '' });
        continue;
      }
      if (file.path === 'SKILL.md') skillMd = content;
      scanText(content, file.path, rules, findings, seen);
      for (const finding of lifecycleFindings(file.path, content)) addFinding(findings, seen, finding);
    } catch {
      addFinding(findings, seen, { ruleId: 'scan-error', severity: 'medium', file: file.path, line: 1, excerpt: '' });
    }
  }
  for (const finding of allowedToolsFindings(context.frontmatter, skillMd)) addFinding(findings, seen, finding);
  return { verdict: verdictOf(findings), findings };
}

/** Any critical finding is dangerous; any other finding is suspicious. */
export function verdictOf(findings: readonly Finding[]): Verdict {
  return findings.some(f => f.severity === 'critical') ? 'dangerous' : findings.length ? 'suspicious' : 'clean';
}

/** Hash sorted, JSON-encoded pairs, preserving boundaries and duplicate entries. */
export function aggregateDigest(files: readonly { path: string; digest: string }[]): string {
  const pairs = files.map(({ path, digest }) => [path, digest] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  return `sha256:${createHash('sha256').update(JSON.stringify(pairs)).digest('hex')}`;
}

/** How many findings a review keeps and shows. */
export const MAX_STORED_FINDINGS = 50;

/** Parse persisted findings defensively: an unusable blob yields no findings. */
export function parseFindings(json: string | null | undefined): Finding[] {
  if (typeof json !== 'string' || json.length === 0) return [];
  const severities = new Set<Severity>(['low', 'medium', 'high', 'critical']);
  const findings: Finding[] = [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    for (const item of parsed.slice(0, MAX_STORED_FINDINGS)) {
      if (typeof item !== 'object' || item === null) continue;
      const row = item as Record<string, unknown>;
      const ruleId = typeof row.ruleId === 'string' ? row.ruleId.slice(0, 80) : '';
      if (ruleId.length === 0) continue;
      const severity = typeof row.severity === 'string' && severities.has(row.severity as Severity)
        ? (row.severity as Severity)
        : 'medium';
      findings.push({
        ruleId,
        severity,
        file: typeof row.file === 'string' ? row.file.slice(0, 300) : '',
        line: typeof row.line === 'number' && Number.isFinite(row.line) ? row.line : 0,
        excerpt: typeof row.excerpt === 'string' ? row.excerpt.slice(0, 500) : '',
      });
    }
  } catch {
    return [];
  }
  return findings;
}
