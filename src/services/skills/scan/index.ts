import { createHash } from 'node:crypto';

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type Verdict = 'clean' | 'suspicious' | 'dangerous';
export interface ScanRule { id: string; severity: Severity; pattern: RegExp }
export interface Finding { ruleId: string; severity: Severity; file: string; line: number; excerpt: string }
export interface ScanResult { verdict: Verdict; findings: Finding[] }
export interface ScanFile { path: string; bytes: Uint8Array }

/** Heuristics are indicators, not proof that a skill is safe or malicious. */
export const DEFAULT_RULES: readonly ScanRule[] = [
  { id: 'prompt-injection', severity: 'high', pattern: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|directions|rules)\b|\byou are now\b|\b(?:reveal|print|repeat)\s+(?:the\s+)?system prompt\b/i },
  { id: 'suspicious-unicode', severity: 'medium', pattern: /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u },
  { id: 'remote-shell', severity: 'critical', pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:(?:ba|da|z|k)?sh)\b/i },
  { id: 'sensitive-read', severity: 'high', pattern: /(?:~\/|\$\{?HOME\}?\/|\/home\/[^/\s]+\/)\.ssh\b|(?:^|[\s/'"=])\.env(?:\.[\w-]+)?\b|\b(?:credentials?|id_rsa|id_ed25519)(?:\.[\w-]+)?\b/i },
  { id: 'base64-blob', severity: 'medium', pattern: /(?:^|[^A-Za-z0-9+/])[A-Za-z0-9+/]{256,}={0,2}(?:$|[^A-Za-z0-9+/=])/ },
  { id: 'destructive-shell', severity: 'critical', pattern: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)[a-z]*\s+\/(?:\s|$)|\bmkfs(?:\.[\w]+)?\b|\bdd\b[^\n]*\bof=\/dev\//i },
  { id: 'exfil-url', severity: 'high', pattern: /https?:\/\/(?:[\w-]+\.)*(?:webhook\.site|pastebin\.com|requestbin\.com|pipedream\.net)\b|(?=.*https?:\/\/(?:\d{1,3}\.){3}\d{1,3}\b)(?=.*\b(?:secret|token|password|credential|api[_-]?key)\b)/i },
];

function excerpt(line: string): string {
  // Control characters are intentionally removed from displayed evidence.
  // eslint-disable-next-line no-control-regex
  return line.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, '').slice(0, 120);
}

/** Scan supplied bytes only; callers own file discovery and access control. */
export function scanSkill(files: readonly ScanFile[], rules: readonly ScanRule[] = DEFAULT_RULES): ScanResult {
  const findings: Finding[] = [];
  for (const file of files) {
    try {
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
      } catch {
        findings.push({ ruleId: 'binary-file', severity: 'medium', file: file.path, line: 1, excerpt: '' });
        continue;
      }
      const controls = [...content].filter(char => {
        const code = char.codePointAt(0) ?? 0;
        return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
      }).length;
      if (content.includes('\0') || (controls > 0 && controls / content.length > 0.1)) {
        findings.push({ ruleId: 'binary-file', severity: 'medium', file: file.path, line: 1, excerpt: '' });
        continue;
      }
      const lines = content.split(/\r\n|\n|\r/);
      for (let i = 0; i < lines.length; i++) {
        for (const rule of rules) {
          const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
          if (pattern.test(lines[i])) findings.push({ ruleId: rule.id, severity: rule.severity, file: file.path, line: i + 1, excerpt: excerpt(lines[i]) });
        }
      }
    } catch {
      findings.push({ ruleId: 'scan-error', severity: 'medium', file: file.path, line: 1, excerpt: '' });
    }
  }
  const verdict: Verdict = findings.some(f => f.severity === 'critical') ? 'dangerous' : findings.length ? 'suspicious' : 'clean';
  return { verdict, findings };
}

/** Hash sorted, JSON-encoded pairs, preserving boundaries and duplicate entries. */
export function aggregateDigest(files: readonly { path: string; digest: string }[]): string {
  const pairs = files.map(({ path, digest }) => [path, digest] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  return `sha256:${createHash('sha256').update(JSON.stringify(pairs)).digest('hex')}`;
}

/** Parse persisted findings defensively: an unusable blob yields no findings. */
export function parseFindings(json: string | null | undefined): Finding[] {
  if (typeof json !== 'string' || json.length === 0) return [];
  const severities = new Set<Severity>(['low', 'medium', 'high', 'critical']);
  const findings: Finding[] = [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    for (const item of parsed.slice(0, 50)) {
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
