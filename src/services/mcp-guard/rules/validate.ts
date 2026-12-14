import type { ParsedRule, RuleDeclaration, RuleExpr } from '../../../contracts/internal/mcp-guard/rules.js';

function readPath(e: RuleExpr): string[] | null {
  if (e.t === 'param') return [];
  if (e.t === 'get') {
    const base = readPath(e.obj);
    return base ? [...base, e.key] : null;
  }
  return null;
}

function reads(e: RuleExpr, out: Set<string>): void {
  const path = readPath(e);
  if (path) {
    if (path.length > 0) out.add(path.join('.'));
    return;
  }
  switch (e.t) {
    case 'get': return reads(e.obj, out);
    case 'bin': case 'log': reads(e.l, out); return reads(e.r, out);
    case 'not': case 'neg': return reads(e.x, out);
    case 'cond': reads(e.c, out); reads(e.a, out); return reads(e.b, out);
    case 'obj': for (const [, v] of e.props) reads(v, out); return undefined;
    default: return undefined;
  }
}

function outputs(e: RuleExpr, decl: RuleDeclaration, errors: string[]): void {
  if (e.t === 'cond') {
    outputs(e.a, decl, errors);
    outputs(e.b, decl, errors);
  } else if (e.t === 'obj') {
    for (const [k, v] of e.props) {
      const allowed = decl.outputs[k];
      if (!allowed) continue;
      if (v.t !== 'lit' || typeof v.v !== 'string') errors.push(`output ${k} must be a literal`);
      else if (!allowed.includes(v.v)) errors.push(`output ${k} "${v.v}" is not permitted (allowed: ${allowed.join(', ')})`);
    }
  }
}

/** Static check against the declared input projection and permitted output codes. */
export function validateRule(rule: ParsedRule, decl: RuleDeclaration): string[] {
  const errors: string[] = [];
  const used = new Set<string>();
  reads(rule.body, used);
  for (const path of [...used].sort()) {
    if (!decl.fields.includes(path)) errors.push(`undeclared field: ${path}`);
  }
  outputs(rule.body, decl, errors);
  return errors;
}
