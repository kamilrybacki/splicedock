// Types for the MCP Guard subject digest (ADR 0017 §1).

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface NamedItem {
  readonly name: string;
  readonly [key: string]: JsonValue;
}

export interface ManifestProjection {
  readonly tools: readonly NamedItem[];
  readonly prompts: readonly NamedItem[];
}

export interface SubjectSections {
  readonly identity: JsonValue;
  readonly capabilities: JsonValue;
  readonly execution: JsonValue;
  readonly policy: JsonValue;
}

export interface GenerationState {
  readonly generation: number;
  readonly subject: string;
  readonly admitted: boolean;
}

export type GenerationEvent =
  | { readonly type: 'revoke' }
  | { readonly type: 'admit' }
  | { readonly type: 'subject-changed'; readonly subject: string };
