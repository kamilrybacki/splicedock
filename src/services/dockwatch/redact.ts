// Every error/log path from a feed run passes through here so a credential
// embedded in a feed URL can never reach a DB row, log line or error message.

import { MIN_SECRET_LEN } from '../../common/secret-limits.js';


export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length < MIN_SECRET_LEN) continue;
    out = out.split(s).join('[REDACTED]').split(encodeURIComponent(s)).join('[REDACTED]');
  }
  return out;
}
