import type { ApprovalVerdict } from '../../src/services/policy/cli/rules.js';

/** The request id of a verdict that names one (approved or pending). A refused
 *  verdict carries no id: failing here says so, where `verdict.id!` would carry
 *  `undefined` into the next call and fail somewhere less obvious. */
export function idOf(verdict: ApprovalVerdict): string {
  if (!('id' in verdict)) throw new Error(`expected an approval request id, got refusal: ${verdict.refused}`);
  return verdict.id;
}

type PendingVerdict = Extract<ApprovalVerdict, { approved: false; id: string }>;

/** The verdict as a pending approval request (with `expires_at` and the optional payload). Throws on
 *  an approved verdict or a refusal, so a test that expects a request fails here with the cause. */
export function pendingOf(verdict: ApprovalVerdict): PendingVerdict {
  if (verdict.approved) throw new Error('expected a pending approval request, got an approved verdict');
  if (!('id' in verdict)) throw new Error(`expected a pending approval request, got refusal: ${verdict.refused}`);
  return verdict;
}
