/**
 * Tells the caller that a tool call leaves the gateway: right before a request goes out, or
 * when a process has started. It spends the approval that the call used. A request is not
 * sent when this rejects.
 */
export type OnSend = () => Promise<void>;
