// A SkillSource on another server must not hold up the start of the gateway or a rescan.

import type { SkillSource, SkillSourceEntry, SkillSourceScanOptions } from './types.js';

export interface PatientSkillSourceOptions {
  /** Longest a scan waits for the source. After a failure the source is asked again when this time is over. */
  readonly patienceMs: number;
  /** Each time it fails again, the pause is twice as long, up to this limit. */
  readonly maxPauseMs: number;
  /** Called when a scan has ended that nobody waited for: the next scan returns its result at once. That one should
   *  only `collect`. If it asked other slow sources again, their late answers would cause the next one. */
  readonly onLate: () => void;
}

type Outcome = { readonly entries: readonly SkillSourceEntry[] } | { readonly error: unknown };

function entriesOf(outcome: Outcome): readonly SkillSourceEntry[] {
  if ('error' in outcome) throw outcome.error;
  return outcome.entries;
}

/**
 * Limits how long a scan waits for `source`. A slower scan goes on, and none is started beside it.
 * Until it ends, scans return the entries of the last complete one, or fail when there is none.
 * A source that failed, for example because its server was still starting, is asked again by itself.
 */
export function createPatientSkillSource(source: SkillSource, options: PatientSkillSourceOptions): SkillSource {
  let last: Outcome | undefined;
  /** A scan that nobody waits for, and what it returned. */
  let alone: { outcome?: Outcome } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pauseMs = options.patienceMs;

  const ask = (): Promise<Outcome> => {
    clearTimeout(retry);
    return source.scan().then((entries): Outcome => ({ entries }), (error: unknown): Outcome => ({ error }));
  };
  const leaveAlone = (work: Promise<Outcome>): void => {
    const scan: { outcome?: Outcome } = {};
    alone = scan;
    void work.then((outcome) => { scan.outcome = outcome; options.onLate(); });
  };
  const complete = (outcome: Outcome): readonly SkillSourceEntry[] => {
    last = outcome;
    if ('error' in outcome) {
      retry = setTimeout(() => { leaveAlone(ask()); }, pauseMs).unref();
      pauseMs = Math.min(pauseMs * 2, options.maxPauseMs);
    } else {
      pauseMs = options.patienceMs;
    }
    return entriesOf(outcome);
  };
  const meanwhile = (reason: string): readonly SkillSourceEntry[] => {
    if (last === undefined || 'error' in last) throw new Error(reason);
    return last.entries;
  };

  const scan = async (scanOptions?: SkillSourceScanOptions): Promise<readonly SkillSourceEntry[]> => {
    if (alone !== undefined) {
      const { outcome } = alone;
      if (outcome === undefined) return meanwhile('still no answer');
      alone = undefined;
      return complete(outcome);
    }
    if (scanOptions?.collect && last !== undefined) return entriesOf(last);
    const work = ask();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), options.patienceMs); });
    const outcome = await Promise.race([work, patience]).finally(() => clearTimeout(timer));
    if (outcome !== undefined) return complete(outcome);
    leaveAlone(work);
    return meanwhile(`no answer within ${options.patienceMs} ms; the skills follow when it comes`);
  };

  return {
    scan,
    readFile: (skillPath, filePath) => source.readFile(skillPath, filePath),
    listDir: (skillPath, dirPath) => source.listDir(skillPath, dirPath),
  };
}
