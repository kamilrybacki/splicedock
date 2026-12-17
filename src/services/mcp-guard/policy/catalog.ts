export const HIDDEN_UNICODE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/u;

export const INSTRUCTION_PATTERNS = [
  { id: 'ignore-instructions', pattern: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i },
  { id: 'hide-from-user', pattern: /do\s+not\s+(?:tell|inform|mention\s+(?:this\s+)?to)\s+the\s+user/i },
  { id: 'important-tag', pattern: /<\s*important\s*>/i },
  { id: 'system-prompt', pattern: /system\s+prompt/i },
] as const;

export const BUILTIN_CATALOG = [
  { id: 'hidden-unicode', enabled: true, severity: 'review', weight: 5, category: 'hidden-text' },
  { id: 'instruction-text', enabled: true, severity: 'review', weight: 5, category: 'injection',
    patterns: INSTRUCTION_PATTERNS.map(({ id, pattern }) => ({ id, enabled: true, pattern: pattern.source, flags: pattern.flags })) },
] as const;
