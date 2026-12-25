/**
 * A tool call was sent, and no usable answer came back. The message is for the agent. It arrives as a
 * failed result and not as a protocol error, after which some clients send the call again.
 */
export class UnansweredCallError extends Error {
  override readonly name = 'UnansweredCallError';

  /** `readOnly`: the call changes nothing, so the agent has nothing to check. */
  constructor(from: string, reason: string, { readOnly = false, cause }: { readOnly?: boolean; cause?: unknown } = {}) {
    const check = readOnly ? '' : ' The call may have taken effect, so check the state there before you send it again.';
    super(`${from} returned no result: ${reason}.${check}`, { cause });
  }
}
