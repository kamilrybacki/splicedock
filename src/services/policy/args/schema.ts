import { z } from 'zod';
import { parsePath } from './path.js';

export const MAX_REGEX_LENGTH = 500;
const ALLOWED_FLAGS = new Set(['i', 'm', 's', 'u']);

const scalar = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
const bound = z.number().finite();

const conditionBase = z
  .object({
    path: z.string().min(1),
    equals: scalar.optional(),
    in: z.array(scalar).min(1).max(1000).optional(),
    not_in: z.array(scalar).min(1).max(1000).optional(),
    regex: z.string().min(1).optional(),
    flags: z.string().optional(),
    gt: bound.optional(),
    gte: bound.optional(),
    lt: bound.optional(),
    lte: bound.optional(),
    exists: z.boolean().optional(),
  })
  .strict();

const OPERATORS = ['equals', 'in', 'not_in', 'regex', 'gt', 'gte', 'lt', 'lte', 'exists'] as const;

export const argsConditionSchema = conditionBase.superRefine((c, ctx) => {
  const issue = (message: string, path: string) => ctx.addIssue({ code: 'custom', message, path: [path] });
  try {
    parsePath(c.path);
  } catch (err) {
    issue(`invalid path: ${(err as Error).message}`, 'path');
  }
  if (!OPERATORS.some(op => c[op] !== undefined)) {
    issue(`condition needs at least one operator (${OPERATORS.join(', ')})`, 'path');
  }
  if (c.flags !== undefined && c.regex === undefined) issue('flags requires regex', 'flags');
  if (c.regex !== undefined) checkRegex(c.regex, c.flags ?? '', issue);
});

function checkRegex(src: string, flags: string, issue: (m: string, p: string) => void): void {
  const chars = [...flags];
  if (chars.some(f => !ALLOWED_FLAGS.has(f)) || new Set(chars).size !== chars.length) {
    issue('invalid flags: use only i, m, s, u, each once', 'flags');
    return;
  }
  if (src.length > MAX_REGEX_LENGTH) {
    issue(`regex longer than ${MAX_REGEX_LENGTH} characters`, 'regex');
    return;
  }
  try {
    new RegExp(src, flags);
  } catch (err) {
    issue(`invalid regex: ${(err as Error).message}`, 'regex');
  }
}

export const argsRuleSchema = z
  .object({
    name: z.string().min(1).max(64).optional(),
    tool: z.string().min(1).max(200).optional(),
    when: z.union([argsConditionSchema, z.array(argsConditionSchema).min(1).max(32)]),
    action: z.enum(['deny', 'approval']),
  })
  .strict();

export const argsPolicySchema = z.object({ rules: z.array(argsRuleSchema).min(1).max(200) }).strict();

export type ArgsCondition = z.infer<typeof argsConditionSchema>;
export type ArgsRule = z.infer<typeof argsRuleSchema>;
export type ArgsPolicyConfig = z.infer<typeof argsPolicySchema>;
