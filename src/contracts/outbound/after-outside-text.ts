/** An agent has got text that others have written, and now it calls something that changes something (ADR 0024). */
export interface AfterOutsideText {
  /** The server, namespace or command that the text came from. */
  readonly source: string;
  /** Whether the call waits for a person. If not, it is only counted. */
  readonly holds: boolean;
  /** With `holds`: a person was asked, and `request` is the id of that. Without: the call has left the gateway, and no person has looked at it. */
  readonly noted: (request?: string) => void;
}
