import type { HttpToolConfig } from '../../config/types.js';

type Param = HttpToolConfig['params'][number];

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function mismatch(format: Param['format'], value: string): string | undefined {
  if (format === 'number' && !(JSON_NUMBER.test(value) && Number.isFinite(Number(value)))) return 'must be a number';
  if (format === 'boolean' && value !== 'true' && value !== 'false') return 'must be true or false';
  return undefined;
}

/** Agents send null for a parameter that they leave out. Only a `json` parameter can carry it to the backend. */
export function withoutNulls(params: readonly Param[], args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const keep = new Set(params.filter(param => param.format === 'json').map(param => param.name));
  return Object.fromEntries(Object.entries(args).filter(([name, value]) => value !== null || keep.has(name)));
}

/**
 * True when a request without the parameter would change something else than the caller means, often
 * everything: `DELETE /items/`. An empty `default` in the config allows it.
 */
export function namesTarget(param: Param, method: HttpToolConfig['method']): boolean {
  return param.in === 'path' && method !== 'GET' && param.default !== '';
}

/**
 * Why the arguments do not fit the declared parameters. The drivers get every argument as text.
 * `emptyIsMissing`: an empty value of this required parameter would change what the call does.
 */
export function paramError(
  params: readonly Param[], args: Readonly<Record<string, string>>, emptyIsMissing: (param: Param) => boolean,
): string | undefined {
  for (const param of params) {
    const value = args[param.name] ?? param.default;
    const missing = value === undefined || (value === '' && emptyIsMissing(param));
    if (param.required && missing) return `Missing required parameter '${param.name}'`;
    const reason = value ? mismatch(param.format, value) : undefined;
    if (reason) return `Parameter '${param.name}' ${reason}`;
  }
  return undefined;
}
