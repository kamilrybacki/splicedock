/** One line per minute says enough about something that fails on every call. */
const QUIET_MS = 60_000;

/** Passes on each message once per minute, whatever its fields say. */
export function quietly(
  warn: (message: string, fields: Record<string, unknown>) => void, now: () => number = Date.now,
): (message: string, fields: Record<string, unknown>) => void {
  const last = new Map<string, number>();
  return (message, fields) => {
    if (now() - (last.get(message) ?? Number.NEGATIVE_INFINITY) < QUIET_MS) return;
    last.set(message, now());
    warn(message, fields);
  };
}
