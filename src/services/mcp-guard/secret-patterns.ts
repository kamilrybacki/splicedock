import type { SecretMatcher } from '../../contracts/outbound/secret-matcher.js';

const RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['api-key-sk', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['bearer-token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
];

/** Pattern-based matcher: no secret inventory is held or exported; only rule ids come back. */
export function createPatternSecretMatcher(): SecretMatcher {
  return {
    match: async text => RULES.filter(([, re]) => re.test(text)).map(([id]) => id),
  };
}
