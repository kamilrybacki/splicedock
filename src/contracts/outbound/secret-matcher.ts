/** Scoped secret detection: reports rule ids only, never the matched text or an inventory. */
export interface SecretMatcher {
  match(text: string): Promise<readonly string[]>;
}
