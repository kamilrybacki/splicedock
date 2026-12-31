/** An agent has got text that others have written, and now it calls something that changes something (ADR 0024). */
export interface AfterOutsideText {
  /** The server, namespace or command that the text came from. */
  readonly source: string;
  /** Whether the call waits for a person. If not, it is only counted. */
  readonly holds: boolean;
  /** Called if no rule is in the way of the call. With `holds`, a person was asked, and `request` is the id of that. */
  readonly noted: (request?: string) => void;
}
