import { parse, type Node } from 'acorn';

/** Deterministic pre-check for a Code Mode script. It never runs the script: it
 *  parses it and answers whether every call is statically visible, bounded and
 *  read-only. The LLM judge may only skip human approval when this check agrees;
 *  anything it cannot prove is reported as a reason to escalate. */

export interface StaticReport {
  /** True only when no reason to escalate was found. */
  readonly clean: boolean;
  /** Short machine-readable reasons, e.g. `not_read_only:vault__write_secret`. */
  readonly reasons: readonly string[];
  /** Literal tool names called, in source order, without duplicates. */
  readonly tools: readonly string[];
}

export interface StaticCheckOptions {
  readonly isReadOnly: (tool: string) => boolean;
  /** More static call sites than this escalate. */
  readonly maxCalls: number;
}

export type ReadOnlyPredicate = (tool: string) => boolean;
/** The server, namespace or CLI of a registered tool. Their names may contain `__`, so the name of a tool does not tell. */
export type OriginLookup = (tool: string) => string | undefined;

// Names that are never read-only, whatever their verb or the operator's patterns say.
const SECRET_NAME = /(secret|token|credential|password|passwd|private|key|cert|pki)/i;
const READ_VERB = /^(list|get|search|query|find|read)([_-].*)?$/;
// A read verb followed by a compound or mutating word (`get_and_delete_pod`) is not read-only.
const COMPOUND_OR_MUTATING = /[_-](and|or|then|with|delete|remove|write|create|update|set|put|post|patch|run|exec|execute|sync|restart|kill|drop|destroy|revoke|grant|issue|send|apply|resolve|add|append|insert|push|replace|rename|move|clear|reset|purge)([_-]|$)/;
// A documented read-only lookup whose verb is not in READ_VERB.
const LOOKUP = 'context7__resolve-library-id';

const globToRegExp = (glob: string): RegExp =>
  new RegExp(`^${glob.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/** What the tool is called at its server or in its namespace. For an unknown tool, everything that this could be. */
function operationsOf(tool: string, origin: string | undefined): string[] {
  if (origin !== undefined && tool.startsWith(`${origin}__`)) return [tool.slice(origin.length + 2)];
  return tool.split('__').slice(1).map((_part, i, parts) => parts.slice(i).join('__'));
}

/** Read-only means a read verb after the `namespace__` prefix, or `__help`, or an
 *  operator-listed glob. A name that looks like it touches secrets never matches. */
export function readOnlyMatcher(extraGlobs: readonly string[], originOf: OriginLookup = () => undefined): ReadOnlyPredicate {
  const extra = extraGlobs.map(globToRegExp);
  const reads = (operation: string): boolean =>
    operation === 'help' || (READ_VERB.test(operation) && !COMPOUND_OR_MUTATING.test(operation));
  return tool => {
    if (tool === '' || SECRET_NAME.test(tool)) return false;
    if (tool === LOOKUP || extra.some(re => re.test(tool))) return true;
    const operations = operationsOf(tool, originOf(tool));
    return operations.length > 0 && operations.every(reads);
  };
}

export const defaultReadOnly: ReadOnlyPredicate = readOnlyMatcher([]);

const FORBIDDEN_NAMES = new Set(['eval', 'Function', 'globalThis', 'Reflect', 'Proxy', 'constructor', '__proto__']);
const ITERATING_METHODS = new Set([
  'map', 'forEach', 'flatMap', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'from', 'sort',
]);
const TOOLS_METHODS = new Set(['call', 'list', 'search']);
const LOOP_NODE = /^(For|ForIn|ForOf|While|DoWhile)(Statement)?$/;
const FUNCTION_NODE = /^(Arrow|Function)/;

type AnyNode = Node & Record<string, unknown>;
const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

interface Scope { readonly inLoop: boolean; readonly inFunction: boolean }

/** Parses the script exactly as the executor wraps it and reports what it can prove. */
export function analyzeScript(code: string, options: StaticCheckOptions): StaticReport {
  const root = parseWrapped(code);
  if (typeof root === 'string') return { clean: false, reasons: [root], tools: [] };

  const reasons = new Set<string>();
  const tools: string[] = [];
  let calls = 0;
  const flag = (reason: string): void => { reasons.add(reason); };

  const recordCall = (node: AnyNode, scope: Scope): void => {
    if (((node.callee as AnyNode).property as AnyNode).name !== 'call') return;
    if (++calls > options.maxCalls) flag(`too_many_calls:${options.maxCalls}`);
    if (scope.inLoop) flag('call_in_loop');
    else if (scope.inFunction) flag('call_in_function');
    const name = literalString((node.arguments as AnyNode[])[0]);
    if (name === undefined) { flag('non_literal_tool_name'); return; }
    if (!tools.includes(name)) tools.push(name);
    if (!options.isReadOnly(name)) flag(`not_read_only:${name.slice(0, 80)}`);
  };

  const childScope = (node: AnyNode, parent: AnyNode | undefined, scope: Scope): Scope => {
    if (LOOP_NODE.test(node.type)) return { ...scope, inLoop: true };
    if (!FUNCTION_NODE.test(node.type)) return scope;
    const callee = parent?.type === 'CallExpression' ? parent.callee : undefined;
    const iterating = isNode(callee) && callee.type === 'MemberExpression'
      && isNode(callee.property) && ITERATING_METHODS.has(callee.property.name as string);
    return { inLoop: scope.inLoop || iterating, inFunction: true };
  };

  const checkIdentifier = (node: AnyNode, parent: AnyNode | undefined, key: string): void => {
    const name = node.name as string;
    const plainProperty = (parent?.type === 'MemberExpression' && key === 'property' && parent.computed !== true)
      || (parent?.type === 'Property' && key === 'key' && parent.computed !== true && parent.shorthand !== true);
    if (FORBIDDEN_NAMES.has(name)) flag('dynamic_code');
    else if (name === 'tools' && !plainProperty) flag('indirect_tools_access');
  };

  const checkNode = (node: AnyNode, parent: AnyNode | undefined, key: string): void => {
    switch (node.type) {
      case 'Identifier': checkIdentifier(node, parent, key); break;
      case 'Literal':
        if (typeof node.value === 'string' && FORBIDDEN_NAMES.has(node.value)) flag('dynamic_code');
        break;
      case 'TemplateElement': {
        const cooked = (node.value as { cooked?: string | null }).cooked;
        if (typeof cooked === 'string' && FORBIDDEN_NAMES.has(cooked)) flag('dynamic_code');
        break;
      }
      case 'ImportExpression': case 'WithStatement': flag('dynamic_code'); break;
      // `this` in the executor's arrow wrapper is the sandbox global, which holds `tools`.
      case 'ThisExpression': flag('indirect_tools_access'); break;
      case 'MemberExpression':
        if (node.computed === true && !staticIndex(node.property)) flag('dynamic_property');
        break;
      default: break;
    }
  };

  const visit = (node: AnyNode, parent: AnyNode | undefined, key: string, scope: Scope): void => {
    if (node.type === 'CallExpression' && isToolsCall(node)) {
      recordCall(node, scope);
      for (const arg of node.arguments as AnyNode[]) visit(arg, node, 'arguments', scope);
      return;
    }
    checkNode(node, parent, key);
    const inner = childScope(node, parent, scope);
    for (const [childKey, value] of Object.entries(node)) {
      if (childKey === 'type' || childKey === 'start' || childKey === 'end') continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) visit(child, node, childKey, inner);
      }
    }
  };

  visit(root, undefined, 'body', { inLoop: false, inFunction: false });
  return { clean: reasons.size === 0, reasons: [...reasons], tools };
}

/** `tools.call(...)`, `tools.list(...)` or `tools.search(...)` with dot access only. */
const isToolsCall = (node: AnyNode): boolean => {
  const callee = node.callee;
  if (!isNode(callee) || callee.type !== 'MemberExpression' || callee.computed === true) return false;
  const { object, property } = callee;
  return isNode(object) && object.type === 'Identifier' && object.name === 'tools'
    && isNode(property) && property.type === 'Identifier' && TOOLS_METHODS.has(property.name as string);
};

const literalString = (node: AnyNode | undefined): string | undefined => {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0) {
    const cooked = ((node.quasis as AnyNode[])[0]?.value as { cooked?: string | null } | undefined)?.cooked;
    return typeof cooked === 'string' ? cooked : undefined;
  }
  return undefined;
};

/** Index access we can reason about: a number or a plain string literal. */
const staticIndex = (node: unknown): boolean =>
  isNode(node) && node.type === 'Literal' && (typeof node.value === 'number' || typeof node.value === 'string');

const WRAPPER_HEAD = '(async () => ';
const WRAPPER_TAIL = '()';

/** Parses the code inside the same wrapper the executor uses and returns the
 *  function body, or a reason string when it does not parse or tries to break out. */
function parseWrapped(code: string): AnyNode | string {
  const wrapped = `${WRAPPER_HEAD}{\n${code}\n})${WRAPPER_TAIL}`;
  let program: AnyNode;
  try {
    program = parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as AnyNode;
  } catch {
    return 'unparseable';
  }
  const [statement, ...rest] = program.body as AnyNode[];
  if (rest.length > 0 || statement?.type !== 'ExpressionStatement') return 'wrapper_escape';
  const call = statement.expression as AnyNode;
  const fn = call.callee as AnyNode | undefined;
  if (call.type !== 'CallExpression' || fn?.type !== 'ArrowFunctionExpression' || (call.arguments as unknown[]).length !== 0) {
    return 'wrapper_escape';
  }
  const block = fn.body as AnyNode;
  // The block must open right after the wrapper head and close right before `)()`.
  const expectedEnd = wrapped.length - WRAPPER_TAIL.length - 1;
  if (block.type !== 'BlockStatement' || block.start !== WRAPPER_HEAD.length || block.end !== expectedEnd) {
    return 'wrapper_escape';
  }
  return block;
}
