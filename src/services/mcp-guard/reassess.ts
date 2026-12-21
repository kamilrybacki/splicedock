const SUBJECT_PREFIX = 'mcp_proxy:';

export interface BoundedReassessDeps<C extends { readonly name: string }> {
  /** Read at call time: upstreams are added and removed at runtime. */
  readonly upstreams: () => readonly C[];
  /** Discovers one upstream again, which re-runs its admission. */
  readonly refresh: (cfg: C) => Promise<void>;
  /** Longest a waiting call is held; the refresh itself carries on. */
  readonly timeoutMs: number;
}

/** Re-assess the upstream behind a guard subject: one refresh per subject at a time, bounded wait, never throws. */
export function createBoundedReassess<C extends { readonly name: string }>(deps: BoundedReassessDeps<C>): (subjectKey: string) => Promise<void> {
  const inFlight = new Map<string, Promise<void>>();
  const start = (subjectKey: string, cfg: C): Promise<void> => {
    const work = deps.refresh(cfg).catch(() => {}).finally(() => inFlight.delete(subjectKey));
    const done = work.then(() => {});
    inFlight.set(subjectKey, done);
    return done;
  };
  const wait = async (work: Promise<void>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, deps.timeoutMs); });
    try {
      await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
  return async subjectKey => {
    const running = inFlight.get(subjectKey);
    if (running) return wait(running);
    const cfg = deps.upstreams().find(c => `${SUBJECT_PREFIX}${c.name}` === subjectKey);
    if (cfg) await wait(start(subjectKey, cfg));
  };
}
