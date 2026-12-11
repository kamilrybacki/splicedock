/** Redacted, bounded preview of canonical args JSON for approval cards and admin lists. */
const SECRET_KEY = /pass|secret|token|key|auth|credential|cookie|session|signature|bearer/i;
const SECRET_VALUE = [
  /\bbearer\s+\S+/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const LONG_TOKEN = /[A-Za-z0-9_-]{32,}/g;
const MAX_STRING = 200;
const MAX_TOTAL = 1000;
const MASK = '[redacted]';

function looksSecret(s: string): boolean {
  if (SECRET_VALUE.some(re => re.test(s))) return true;
  return (s.match(LONG_TOKEN) ?? []).some(t => /\d/.test(t) && /[A-Za-z]/.test(t));
}

function clean(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    if (looksSecret(value)) return MASK;
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...` : value;
  }
  if (depth > 16 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(v => clean(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? MASK : clean(v, depth + 1);
  return out;
}

export function redactArgsPreview(canonical: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(canonical);
  } catch {
    return '[unreadable]';
  }
  const text = JSON.stringify(clean(parsed, 0));
  return text.length > MAX_TOTAL ? `${text.slice(0, MAX_TOTAL)}...` : text;
}

/** The `rule` value stored on approval rows created by an argument policy. */
export const ARGS_POLICY_RULE = 'args_policy';

/** A script approval binds the whole script, so the approver must see all of it:
 *  a truncated or masked preview would let a long script hide its tail. */
const CODE_MODE_TOOL = 'code_mode__execute';
function fullScript(canonical: string | undefined): string | undefined {
  try {
    const code = (JSON.parse(canonical ?? '') as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch { return undefined; }
}

/** What an approval card may show for a stored argv. CLI rows show the argv as
 *  is. Argument-policy rows hold the canonical JSON of the call arguments, so
 *  they show a redacted preview instead. */
export function displayArgv(rule: string | undefined, argvJson: string, tool?: string): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(argvJson); } catch { return rule === ARGS_POLICY_RULE ? ['[unreadable]'] : []; }
  const list = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  if (rule !== ARGS_POLICY_RULE) return list;
  const full = tool === CODE_MODE_TOOL ? fullScript(list[0]) : undefined;
  return [full ?? redactArgsPreview(list[0] ?? '')];
}
