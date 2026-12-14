// Typed expression tree for operator-authored rules (ADR 0017 §6). No host objects.

export type RuleLiteral = string | number | boolean | null;

export type RuleExpr =
  | { readonly t: 'lit'; readonly v: RuleLiteral }
  | { readonly t: 'param' }
  | { readonly t: 'get'; readonly obj: RuleExpr; readonly key: string }
  | { readonly t: 'bin'; readonly op: '===' | '!==' | '<' | '<=' | '>' | '>='; readonly l: RuleExpr; readonly r: RuleExpr }
  | { readonly t: 'log'; readonly op: '&&' | '||' | '??'; readonly l: RuleExpr; readonly r: RuleExpr }
  | { readonly t: 'not'; readonly x: RuleExpr }
  | { readonly t: 'neg'; readonly x: RuleExpr }
  | { readonly t: 'cond'; readonly c: RuleExpr; readonly a: RuleExpr; readonly b: RuleExpr }
  | { readonly t: 'obj'; readonly props: readonly (readonly [string, RuleExpr])[] };

export interface ParsedRule {
  readonly param: string;
  readonly body: RuleExpr;
}

export interface RuleDeclaration {
  /** Dotted paths the rule may read. */
  readonly fields: readonly string[];
  /** Permitted literal values per output key (e.g. kind, action, reason). */
  readonly outputs: Readonly<Record<string, readonly string[]>>;
}

export interface RuleLimits {
  readonly maxSteps: number;
  readonly maxOutputBytes: number;
}

export type RuleResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: 'missing-input' | 'budget' | 'output-too-large' | 'type-error' };
