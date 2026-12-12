// ADR 0015 slice 2: secret screening for agent-authored skills.
//
// Hard secrets reject the draft; soft findings are flagged for the reviewer.
// Nothing is redacted. Results carry the rule id, file and line only: the
// matched text is never returned, so it cannot reach a tool result or a log.
// Quantifiers are bounded so a hostile 64 KB line cannot cause heavy backtracking.

import type { Finding } from './scan/index.js';
import type { BundleFile } from './upload.js';

export interface HardSecretHit {
  ruleId: string;
  file: string;
  line: number;
}

export interface LearnSecretScan {
  hard: HardSecretHit[];
  soft: Finding[];
}

interface Rule {
  id: string;
  pattern: RegExp;
}

const HARD_RULES: readonly Rule[] = [
  { id: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { id: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/ },
  { id: 'private-key', pattern: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/ },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,2048}\.eyJ[A-Za-z0-9_-]{10,2048}\.[A-Za-z0-9_-]{10,2048}/ },
  { id: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,255}/ },
  {
    id: 'secret-assignment',
    pattern: /(?:password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token)\w{0,32}\s{0,8}[:=]\s{0,8}["']?[^\s"'<>$`{}]{8,256}/i,
  },
  { id: 'url-credentials', pattern: /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{1,64}:[^\s/@]{3,128}@/i },
];

const SOFT_RULES: readonly Rule[] = [
  {
    id: 'private-ip',
    pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/,
  },
  { id: 'internal-hostname', pattern: /\b[a-z0-9-]{1,63}\.(?:internal|lan|local|home|corp|intranet)\b/i },
  { id: 'email-address', pattern: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/ },
  { id: 'home-path', pattern: /\/(?:home|Users)\/[A-Za-z0-9._-]{1,64}\// },
];

const decoder = new TextDecoder('utf-8');

function scanLines(files: readonly BundleFile[], rules: readonly Rule[]): { rule: Rule; file: string; line: number }[] {
  const hits: { rule: Rule; file: string; line: number }[] = [];
  for (const file of files) {
    decoder.decode(file.bytes).split(/\r?\n/).forEach((text, index) => {
      for (const rule of rules) {
        if (rule.pattern.test(text)) hits.push({ rule, file: file.path, line: index + 1 });
      }
    });
  }
  return hits;
}

/** Screen bundle files for secrets. Never returns matched text. */
export function scanLearnSecrets(files: readonly BundleFile[]): LearnSecretScan {
  return {
    hard: scanLines(files, HARD_RULES).map((h) => ({ ruleId: h.rule.id, file: h.file, line: h.line })),
    soft: scanLines(files, SOFT_RULES).map((h) => ({
      ruleId: h.rule.id,
      severity: 'medium' as const,
      file: h.file,
      line: h.line,
      excerpt: '',
    })),
  };
}
