// A SkillSource on another server must not hold up the start of the gateway or a rescan.

import type { SkillSource, SkillSourceEntry, SkillSourceScanOptions } from './types.js';

export interface PatientSkillSourceOptions {
  /** Longest a scan waits for the source. */
  readonly patienceMs: number;
  /** Called when a slower scan has ended: the next scan returns its result at once. That one should
   *  only `collect`. If it asked other slow sources again, their late answers would cause the next one. */
  readonly onLate: () => void;
}

type Outcome = { readonly entries: readonly SkillSourceEntry[] } | { readonly error: unknown };

/**
 * Limits how long a scan waits for `source`. A slower scan goes on, and none is started beside it.
 * Until it ends, scans return the entries of the last complete one, or fail when there is none.
 */
export function createPatientSkillSource(source: SkillSource, options: PatientSkillSourceOptions): SkillSource {
  let last: Outcome | undefined;
  let slow: { outcome?: Outcome } | undefined;

  const meanwhile = (reason: string): readonly SkillSourceEntry[] => {
    if (last === undefined || 'error' in last) throw new Error(reason);
    return last.entries;
  };
  const complete = (outcome: Outcome): readonly SkillSourceEntry[] => {
    last = outcome;
    if ('error' in outcome) throw outcome.error;
    return outcome.entries;
  };

  const scan = async (scanOptions?: SkillSourceScanOptions): Promise<readonly SkillSourceEntry[]> => {
    if (slow !== undefined) {
      const { outcome } = slow;
      if (outcome === undefined) return meanwhile('still no answer');
      slow = undefined;
      return complete(outcome);
    }
    if (scanOptions?.collect && last !== undefined) return complete(last);
    const work = source.scan().then((entries): Outcome => ({ entries }), (error: unknown): Outcome => ({ error }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), options.patienceMs); });
    const outcome = await Promise.race([work, patience]).finally(() => clearTimeout(timer));
    if (outcome !== undefined) return complete(outcome);

    const pending: { outcome?: Outcome } = {};
    slow = pending;
    void work.then((late) => { pending.outcome = late; options.onLate(); });
    return meanwhile(`no answer within ${options.patienceMs} ms; the skills follow when it comes`);
  };

  return {
    scan,
    readFile: (skillPath, filePath) => source.readFile(skillPath, filePath),
    listDir: (skillPath, dirPath) => source.listDir(skillPath, dirPath),
  };
}
