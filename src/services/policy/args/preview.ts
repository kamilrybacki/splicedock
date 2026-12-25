/** Redacted views of the canonical args JSON of a held call. */
const SECRET_KEY = /pass|secret|token|key|auth|credential|cookie|session|signature|bearer/i;
/** Names that only look like one and say which object the call is about. Their values are still checked. */
const PLAIN_KEY = /^(issue|project|object|primary|foreign|sort|partition|cache|row)[_-]?keys?$|^key[_-]?names?$|^keywords?$|^authors?$/i;
/** Just `key` names an object in one tool and holds a credential in another. Its value is shown,
 *  but there a token is hidden from half the usual length on. */
const BARE_KEY = /^keys?$/i;
const SHORT_TOKEN = /[A-Za-z0-9]{16,}/g;
const SECRET_VALUE = /\bbearer\s+\S+|\bsk-[\w-]{16,}|\beyJ[\w-]{10,512}\.[\w.-]{0,4096}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi;
const LONG_TOKEN = /[A-Za-z0-9_-]{32,}/g;
/** Kubernetes object names and UUIDs: short lowercase parts joined by hyphens. */
const OBJECT_NAME = /^[a-z0-9]{1,20}(?:-[a-z0-9]{1,20})+$/;
const PATH_OR_URL = /^(?:\w+:\/)?\.{0,2}\//;
const MAX_AGENT_CHARS = 1000;
const MASK = '[redacted]';

const isToken = (text: string): boolean => /\d/.test(text) && /[A-Za-z]/.test(text) && !OBJECT_NAME.test(text);
const hideTokens = (text: string, shape: RegExp): string => text.replace(shape, part => (isToken(part) ? MASK : part));

/** Hides the words that look like a secret and keeps the rest readable. */
function redactText(text: string): string {
  return text.replace(SECRET_VALUE, MASK).replace(/\S{32,}/g, word => {
    const masked = hideTokens(word, LONG_TOKEN);
    return masked === word || PATH_OR_URL.test(word) ? masked : MASK;
  });
}

function redact(value: unknown, bareKey = false): unknown {
  if (typeof value === 'string') return bareKey ? hideTokens(redactText(value), SHORT_TOKEN) : redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => redact(item, bareKey));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const bare = BARE_KEY.test(k);
    out[k] = SECRET_KEY.test(k) && !bare && !PLAIN_KEY.test(k) ? MASK : redact(v, bare);
  }
  return out;
}

/** All arguments, with values that look like secrets hidden. Canonical JSON bounds size and depth. */
export function redactArgs(canonical: string): string {
  try {
    return JSON.stringify(redact(JSON.parse(canonical)));
  } catch {
    return '[unreadable]';
  }
}

/** The start of it, for the agent that made the call and knows its arguments. */
export function redactArgsPreview(canonical: string): string {
  const text = redactArgs(canonical);
  return text.length > MAX_AGENT_CHARS ? `${text.slice(0, MAX_AGENT_CHARS)}...` : text;
}

/** The `rule` value stored on approval rows created by an argument policy. */
export const ARGS_POLICY_RULE = 'args_policy';

/** A script approval binds the whole script, so nothing in it may be masked. */
const CODE_MODE_TOOL = 'code_mode__execute';
function fullScript(canonical: string | undefined): string | undefined {
  try {
    const code = (JSON.parse(canonical ?? '') as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch { return undefined; }
}

function storedArgv(argvJson: string): string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(argvJson);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch { return undefined; }
}

/** What the approver sees of a stored argv, always in full: a cut preview would let a long
 *  call hide its tail. CLI rows show the argv as is. Argument-policy rows hold the canonical
 *  JSON of the call arguments, so values that look like secrets are masked. */
export function displayArgv(rule: string | undefined, argvJson: string, tool?: string): string[] {
  const list = storedArgv(argvJson);
  if (rule !== ARGS_POLICY_RULE) return list ?? [];
  if (!list) return ['[unreadable]'];
  const script = tool === CODE_MODE_TOOL ? fullScript(list[0]) : undefined;
  return [script ?? redactArgs(list[0] ?? '')];
}

/** An emoji, or in the group a character without a visible form of its own: controls, format characters,
 *  blanks and every space but the ordinary one. Line breaks and tabs stay. */
const INVISIBLE = new RegExp(String.raw`\p{RGI_Emoji}|((?![\n\t ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\u{1d159}])`, 'gv');

/** Writes the characters nobody can see as `\uXXXX`, as JSON and JavaScript do. An emoji can have some in it and stays whole. */
export function showInvisible(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(INVISIBLE, (match, hidden: string | undefined) =>
    hidden === undefined ? match : hidden.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
}

/** A held call on one line, from `displayArgv`. An argument that is empty or has a space, a quote or a
 *  backslash in it is written as a JSON string, so two different calls never look the same. */
export function commandText(rule: string, argv: readonly string[]): string {
  const quote = (arg: string): string => (/^$|[\s"\\]/.test(arg) ? JSON.stringify(arg) : arg);
  return showInvisible((rule === ARGS_POLICY_RULE ? argv : argv.map(quote)).join(' '));
}

/** What the agent gets back about its own held call. */
export function agentArgv(argvJson: string): string[] {
  const list = storedArgv(argvJson);
  return [list ? redactArgsPreview(list[0] ?? '') : '[unreadable]'];
}
