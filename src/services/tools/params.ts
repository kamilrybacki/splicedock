import type { HttpToolConfig } from '../../config/types.js';

type Param = HttpToolConfig['params'][number];

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function mismatch(format: Param['format'], value: string): string | undefined {
  if (format === 'number' && !(JSON_NUMBER.test(value) && Number.isFinite(Number(value)))) return 'must be a number';
  if (format === 'boolean' && value !== 'true' && value !== 'false') return 'must be true or false';
  return undefined;
}

/** Why the arguments do not fit the declared formats. The drivers get every argument as text. */
export function paramError(params: readonly Param[], args: Readonly<Record<string, string>>): string | undefined {
  for (const param of params) {
    const value = args[param.name] ?? param.default ?? '';
    const reason = value === '' ? undefined : mismatch(param.format, value);
    if (reason) return `Parameter '${param.name}' ${reason}`;
  }
  return undefined;
}
