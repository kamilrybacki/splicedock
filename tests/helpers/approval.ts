import type { ApprovalVerdict } from '../../src/services/policy/cli/rules.js';

/** The request id of a verdict that names one (approved or pending). A refused
 *  verdict carries no id: failing here says so, where `verdict.id!` would carry
 *  `undefined` into the next call and fail somewhere less obvious. */
export function idOf(verdict: ApprovalVerdict): string {
  if (!('id' in verdict)) throw new Error(`expected an approval request id, got refusal: ${verdict.refused}`);
  return verdict.id;
}
