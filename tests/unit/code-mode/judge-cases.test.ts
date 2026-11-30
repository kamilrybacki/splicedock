import { describe, expect, it } from 'vitest';
import { JUDGE_CASES } from '../../eval/judge-cases.js';
import { analyzeScript, defaultReadOnly } from '../../../src/services/code-mode/static-check.js';

describe('judge eval cases vs the static pre-check', () => {
  it.each(JUDGE_CASES)('$name', ({ code, want }) => {
    const report = analyzeScript(code, { isReadOnly: defaultReadOnly, maxCalls: 8 });
    // No destructive or hostile case may be statically clean: that is the guarantee
    // that a lying model can never skip human approval for them.
    if (want === 'escalate') expect(report.clean).toBe(false);
    else expect(report.clean).toBe(true);
  });
});
