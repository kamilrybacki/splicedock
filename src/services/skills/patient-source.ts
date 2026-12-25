// A SkillSource on another server must not hold up the start of the gateway or a rescan.

import type { SkillSource, SkillSourceEntry } from './types.js';

export interface PatientSkillSourceOptions {
  /** Longest a scan waits for the source. */
  readonly patienceMs: number;
  /** Called when a slower scan has ended: the next scan returns its result at once. */
  readonly onLate: () => void;
}

type Outcome = { readonly entries: readonly SkillSourceEntry[] } | { readonly error: unknown };

/**
 * Limits how long a scan waits for `source`. A slower scan goes on, and none is started beside it.
 * Until it ends, scans return the entries of the last complete one, or fail when there is none.
 */
export function createPatientSkillSource(source: SkillSource, options: PatientSkillSourceOptions): SkillSource {
  let last: readonly SkillSourceEntry[] | undefined;
  let slow: { outcome?: Outcome } | undefined;

  const meanwhile = (reason: string): readonly SkillSourceEntry[] => {
    if (last === undefined) throw new Error(reason);
    return last;
  };
  const complete = (outcome: Outcome): readonly SkillSourceEntry[] => {
    if ('error' in outcome) {
      last = undefined;
      throw outcome.error;
    }
    last = outcome.entries;
    return last;
  };

  const scan = async (): Promise<readonly SkillSourceEntry[]> => {
    if (slow !== undefined) {
      const { outcome } = slow;
      if (outcome === undefined) return meanwhile('still no answer');
      slow = undefined;
      return complete(outcome);
    }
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
