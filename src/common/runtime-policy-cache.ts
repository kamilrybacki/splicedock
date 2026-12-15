/** A single read per cache generation, including on an outage. Invalidating
 * during a read prevents its result from replacing a newer snapshot. */
export function createRuntimePolicyCache<T>(options: {
  readonly load: () => Promise<T>;
  readonly fallback: () => T;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly onError?: () => void;
}) {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? 5000;
  let cached: { readonly value: T; readonly expires: number } | undefined;
  let pending: Promise<T> | undefined;
  let generation = 0;

  async function current(): Promise<T> {
    if (cached && now() < cached.expires) return cached.value;
    if (pending) return pending;
    const readGeneration = generation;
    pending = Promise.resolve().then(options.load).catch(() => {
      try { options.onError?.(); } catch { /* Reporting cannot prevent fallback. */ }
      return options.fallback();
    }).then(value => {
      if (readGeneration !== generation) return current();
      cached = { value, expires: now() + ttl };
      pending = undefined;
      return value;
    });
    return pending;
  }

  return {
    current,
    invalidate() {
      generation++;
      cached = undefined;
      pending = undefined;
    },
  };
}
