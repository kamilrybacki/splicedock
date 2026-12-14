import { parseExpressionAt, type Node } from 'acorn';
import type { ParsedRule, RuleExpr } from '../../../contracts/internal/mcp-guard/rules.js';

export class RuleParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleParseError';
  }
}

export const MAX_SOURCE = 2000;
export const MAX_DEPTH = 32;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BIN_OPS = new Set(['===', '!==', '<', '<=', '>', '>=']);
const LOG_OPS = new Set(['&&', '||', '??']);

// acorn's public types are loose; the allowlist below narrows by `type`.
type N = Node & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const fail = (msg: string): never => {
  throw new RuleParseError(msg);
};

function key(prop: N): string {
  if (prop.type !== 'Property' || prop.computed || prop.shorthand || prop.method || prop.kind !== 'init') {
    fail('unsupported object property');
  }
  const k = prop.key as N;
  const name = k.type === 'Identifier' ? (k.name as string) : k.type === 'Literal' && typeof k.value === 'string' ? k.value : fail('unsupported property key');
  if (FORBIDDEN_KEYS.has(name)) fail(`forbidden key: ${name}`);
  return name;
}

function convert(node: N, param: string, depth: number): RuleExpr {
  if (depth > MAX_DEPTH) fail('expression too deep');
  const next = depth + 1;
  const go = (n: N): RuleExpr => convert(n, param, next);
  switch (node.type) {
    case 'Literal':
      if (node.regex || node.bigint !== undefined) return fail('unsupported literal');
      return { t: 'lit', v: node.value as string | number | boolean | null };
    case 'Identifier':
      return node.name === param ? { t: 'param' } : fail(`unknown identifier: ${node.name}`);
    case 'MemberExpression': {
      if (node.computed || node.optional || node.property.type !== 'Identifier') return fail('only static property reads are allowed');
      const name = node.property.name as string;
      if (FORBIDDEN_KEYS.has(name)) fail(`forbidden key: ${name}`);
      return { t: 'get', obj: go(node.object), key: name };
    }
    case 'BinaryExpression':
      return BIN_OPS.has(node.operator) ? { t: 'bin', op: node.operator, l: go(node.left), r: go(node.right) } : fail(`unsupported operator: ${node.operator}`);
    case 'LogicalExpression':
      return LOG_OPS.has(node.operator) ? { t: 'log', op: node.operator, l: go(node.left), r: go(node.right) } : fail(`unsupported operator: ${node.operator}`);
    case 'UnaryExpression':
      if (node.operator === '!') return { t: 'not', x: go(node.argument) };
      if (node.operator === '-') return { t: 'neg', x: go(node.argument) };
      return fail(`unsupported operator: ${node.operator}`);
    case 'ConditionalExpression':
      return { t: 'cond', c: go(node.test), a: go(node.consequent), b: go(node.alternate) };
    case 'ObjectExpression': {
      const seen = new Set<string>();
      const props = (node.properties as N[]).map(p => {
        if (p.type === 'SpreadElement') return fail('spread is not allowed');
        const k = key(p);
        if (seen.has(k)) fail(`duplicate key: ${k}`);
        seen.add(k);
        return [k, go(p.value)] as const;
      });
      return { t: 'obj', props };
    }
    default:
      return fail(`unsupported syntax: ${node.type}`);
  }
}

/** Parses a bare arrow-function expression into the allowlisted expression tree. */
export function parseRule(source: string): ParsedRule {
  if (source.length > MAX_SOURCE) fail('source too large');
  let root: N;
  try {
    root = parseExpressionAt(source, 0, { ecmaVersion: 2022 }) as N;
  } catch (e) {
    return fail(`syntax error: ${(e as Error).message}`);
  }
  if (source.slice(root.end).trim() !== '') fail('trailing input after the expression');
  if (root.type !== 'ArrowFunctionExpression') fail('rule must be an arrow function');
  if (root.async || root.generator || !root.expression) fail('rule must be a synchronous expression-bodied arrow');
  const params = root.params as N[];
  if (params.length !== 1 || params[0].type !== 'Identifier') fail('rule takes exactly one identifier parameter');
  const param = params[0].name as string;
  return { param, body: convert(root.body, param, 0) };
}
