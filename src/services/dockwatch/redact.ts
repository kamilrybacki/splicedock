// Every error/log path from a feed run passes through here so a credential
// embedded in a feed URL can never reach a DB row, log line or error message.

/** Shorter strings are not masked (they would shred ordinary text); stored keys must be at least this long. */
export const MIN_SECRET_LEN = 4;

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length < MIN_SECRET_LEN) continue;
    out = out.split(s).join('[REDACTED]').split(encodeURIComponent(s)).join('[REDACTED]');
  }
  return out;
}
