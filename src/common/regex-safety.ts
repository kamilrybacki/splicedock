// Operator regexes run over every line of untrusted skill content on every replica, so a catastrophic
// pattern is a denial of service. Static checks reject the known-bad shapes; a timed probe in a vm
// (which can interrupt a running regex) catches polynomial blow-ups the static check cannot see.

import vm from 'node:vm';

const PROBE_TIMEOUT_MS = 50;
const PROBES: readonly string[] = [
  `${'a'.repeat(20_000)}!`,
  `${'a '.repeat(10_000)}!`,
  `${'ab'.repeat(10_000)}!`,
  `${'/'.repeat(20_000)}!`,
];

export const ALLOWED_FLAGS = 'imsu';

export function flagsAllowed(flags: string): boolean {
  return [...flags].every((f, i) => ALLOWED_FLAGS.includes(f) && flags.indexOf(f) === i);
}

interface Group { readonly hasQuantifier: boolean; readonly hasAlternation: boolean }

/** The quantifier at `i` (if any) and whether it can repeat more than once. */
function quantifierAt(p: string, i: number): { readonly length: number; readonly repeats: boolean } | undefined {
  const c = p[i];
  if (c === '*' || c === '+') return { length: 1, repeats: true };
  if (c === '?') return { length: 1, repeats: false };
  if (c === '{') {
    const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(p.slice(i));
    if (!m) return undefined;
    const max = m[2] === undefined ? Number(m[1]) : m[3] === '' ? Infinity : Number(m[3]);
    return { length: m[0].length, repeats: max > 1 };
  }
  return undefined;
}

/** Reject nested/alternated repetition, backreferences and lookbehind. Returns a reason or undefined. */
export function staticRejection(pattern: string): string | undefined {
  if (/\\[1-9]|\\k</.test(pattern)) return 'backreferences are not allowed';
  if (/\(\?<[=!]/.test(pattern)) return 'lookbehind is not allowed';
  const stack: Group[] = [];
  let inClass = false;
  let current: { hasQuantifier: boolean; hasAlternation: boolean } = { hasQuantifier: false, hasAlternation: false };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push(current); current = { hasQuantifier: false, hasAlternation: false }; continue; }
    if (c === '|') { current.hasAlternation = true; continue; }
    if (c === ')') {
      const body = current;
      current = stack.pop() ?? { hasQuantifier: false, hasAlternation: false };
      const q = quantifierAt(pattern, i + 1);
      if (q) {
        if (q.repeats && (body.hasQuantifier || body.hasAlternation)) return 'nested repetition can backtrack catastrophically';
        current.hasQuantifier = current.hasQuantifier || q.repeats || body.hasQuantifier;
        i += q.length;
      } else if (body.hasQuantifier) current.hasQuantifier = true;
      continue;
    }
    const q = quantifierAt(pattern, i);
    if (q) { if (q.repeats) current.hasQuantifier = true; i += q.length - 1; }
  }
  return undefined;
}

/** Run the compiled pattern against adversarial inputs under a hard timeout. */
function probeSlow(re: RegExp): boolean {
  for (const probe of PROBES) {
    try {
      vm.runInNewContext('re.test(s)', { re: new RegExp(re.source, re.flags), s: probe }, { timeout: PROBE_TIMEOUT_MS });
    } catch {
      return true;
    }
  }
  return false;
}

/** A reason the pattern cannot be accepted, or undefined when it is safe to run. */
export function patternRejection(pattern: string, flags: string): string | undefined {
  if (!flagsAllowed(flags)) return `flags must be a subset of "${ALLOWED_FLAGS}" without repeats`;
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch {
    return 'does not compile';
  }
  const reason = staticRejection(pattern);
  if (reason) return reason;
  if (probeSlow(re)) return 'matches too slowly on adversarial input';
  return undefined;
}

const WINDOW_CHARS = 2048;
const scan = new vm.Script(`
  texts.map(fields => fields.some(text => {
    for (let start = 0; start < Math.max(1, text.length); start += windowChars / 2) {
      if (re.test(text.slice(start, start + windowChars))) return true;
      if (start + windowChars >= text.length) break;
    }
    return false;
  }))
`);

/** One time limit for the entire rule, with independent bounded regex inputs. */
export function matchRegexWindows(re: RegExp, texts: readonly (readonly string[])[]): readonly boolean[] {
  return scan.runInNewContext({ re, texts, windowChars: WINDOW_CHARS }, { timeout: PROBE_TIMEOUT_MS }) as boolean[];
}
