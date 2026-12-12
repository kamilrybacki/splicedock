// ADR 0015 slice 2: the `skill__learn` builtin tool. An agent hands over the
// content of a skill it wants to keep; the server writes it as a draft into the
// learn directory and routes it to review. This file is only the boundary:
// Zod validation, caller identity and result shaping. Every rule lives in
// `skills/learn.ts`.
//
// The tool takes no URL and no raw SKILL.md. Origin and review state come from
// where the server writes the draft, never from anything the agent claims.

import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { currentCaller } from '../../../../../common/request/context.js';
import { LEARN_LIMITS } from '../../../../skills/learn-bundle.js';
import {
  LEARN_TOOL_NAME,
  type LearnFailure,
  type LearnResult,
  type SkillLearner,
} from '../../../../skills/learn.js';
import { registerBuiltinTool, unregisterBuiltinTool, type BuiltinTool } from './builtin.js';

export const SKILL_LEARN_TOOL = LEARN_TOOL_NAME;

/** Per-field ceilings; the learner enforces the real bundle limits again. */
const MAX_FIELD_BYTES = LEARN_LIMITS.maxTotalBytes;

const learnArgsSchema = z
  .object({
    name: z.string().min(1).max(64),
    description: z.string().min(1).max(1024),
    body: z.string().max(MAX_FIELD_BYTES),
    files: z
      .array(z.object({ path: z.string().min(1).max(256), content: z.string().max(MAX_FIELD_BYTES) }).strict())
      .max(LEARN_LIMITS.maxFiles - 1)
      .optional(),
  })
  .strict();

const text = (value: string): CompatibilityCallToolResult => ({ content: [{ type: 'text', text: value }] });
const errorText = (value: string): CompatibilityCallToolResult => ({ ...text(value), isError: true });
const errorBody = (body: Record<string, unknown>): CompatibilityCallToolResult =>
  errorText(JSON.stringify(body));

const TOOL_DEF: Tool = {
  name: SKILL_LEARN_TOOL,
  description:
    'Save a reusable skill you wrote as a draft. It is not served until an operator approves it. ' +
    'Send plain text only: a name, a one-line description and the SKILL.md body (no frontmatter), ' +
    'plus optional .md/.txt reference files. Secrets are refused. At most 10 files and 64 KB in total.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'description', 'body'],
    properties: {
      name: { type: 'string', description: 'Lowercase skill name, e.g. "deploy-checklist".' },
      description: { type: 'string', description: 'One line saying what the skill does and when to use it.' },
      body: { type: 'string', description: 'The SKILL.md markdown body, without frontmatter.' },
      files: {
        type: 'array',
        description: 'Extra reference files (.md or .txt only), with paths relative to the skill.',
        maxItems: LEARN_LIMITS.maxFiles - 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'content'],
          properties: { path: { type: 'string' }, content: { type: 'string' } },
        },
      },
    },
  },
};

function failureBody(failure: LearnFailure): Record<string, unknown> {
  return {
    error: failure.code,
    message: failure.message,
    // The MCP result carries no HTTP status; the ADR's 429 is mirrored here.
    ...(failure.code === 'quota_exceeded' ? { status: 429 } : {}),
    ...(failure.quota && failure.quota !== 'ok' ? { quota: failure.quota } : {}),
    ...(failure.digest ? { digest: failure.digest } : {}),
    ...(failure.verdict ? { verdict: failure.verdict } : {}),
    ...(failure.findings ? { findings: failure.findings } : {}),
  };
}

function shape(result: LearnResult): CompatibilityCallToolResult {
  if (!result.ok) return errorBody(failureBody(result));
  return text(JSON.stringify(result));
}

/** The name the caller sent, for the audit line only; any other shape is dropped. */
function rawName(args: unknown): unknown {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>).name : undefined;
}

function skillLearnTool(learner: SkillLearner): BuiltinTool {
  return {
    def: TOOL_DEF,
    listPosition: 'tail',
    // Only the per-profile skillLearn flag turns this on. A `tools:` allowance
    // or `hasSkills` must never expose a write path.
    availableFor: (access) => access.skillLearn,
    async call(args) {
      const caller = currentCaller();
      // The `?profile=` query path is spoofable, so an unauthenticated caller
      // cannot own drafts or spend another profile's quota.
      if (!caller || !caller.authenticated) {
        return errorBody({ error: 'unauthenticated', message: 'skill__learn needs an authenticated caller' });
      }
      const identity = { profile: caller.profile, tokenId: caller.tokenId };
      const parsed = learnArgsSchema.safeParse(args);
      if (!parsed.success) {
        // Charged and audited like any other call, so malformed input is not free.
        const message = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ');
        return errorBody(failureBody(learner.refuse(identity, rawName(args), message)));
      }
      const { name, description, body, files } = parsed.data;
      try {
        const result = await learner.learn(identity, { name, description, body, files: files ?? [] });
        return shape(result);
      } catch {
        // The cause may carry paths or content, so it is not echoed; the learner audits its own failures.
        return errorBody({ error: 'unavailable', message: 'skill__learn failed; try again later' });
      }
    },
  };
}

/** Registers `skill__learn`, or removes it when no learner is wired. Idempotent. */
export function registerSkillLearnTool(learner: SkillLearner | undefined): void {
  if (!learner) {
    unregisterBuiltinTool(SKILL_LEARN_TOOL);
    return;
  }
  registerBuiltinTool(skillLearnTool(learner));
}
