// Admin routes for runtime access-policy overrides. Any tool type can carry a
// policy ({cli?, args?, require_strong?}); the PolicyStore validator rejects
// sections that do not fit the tool. Mounted under the auth-gated scope, so
// every endpoint needs the Bearer header or the WebUI session cookie.

import type { FastifyInstance, FastifyReply } from 'fastify';

import type { CliPassthroughToolConfig, ToolAccessPolicy } from '../../../../../config/types.js';
import { cliToolPolicySchema, toolAccessPolicySchema, type ToolConfig } from '../../../../../config/schema.js';
import { compilePolicy, PolicyCompileError } from '../../../../policy/cli/rules.js';
import { previewCall } from '../../../../policy/preview.js';
import type { PolicyStore } from '../../../../policy/base.js';
import { AccessPolicyError } from '../../../../policy/access.js';
import type { CliProfileRegistry } from '../../../../policy/cli/profiles/index.js';

/** Looks a tool config up by its config name (file and runtime tools). */
export interface PolicyRouteTools {
  list(): readonly ToolConfig[];
  get(name: string): ToolConfig | undefined;
}

function notFound(reply: FastifyReply, what: string): void {
  reply.code(404).send({ error: { code: 'not_found', message: `${what} not found` } });
}

function invalidPolicy(reply: FastifyReply, message: string): void {
  reply.code(400).send({ error: { code: 'invalid_policy', message } });
}

/** Reads a full access policy ({cli?, args?, require_strong?}) or its bare `cli` part. */
function readPolicy(raw: unknown): { policy: ToolAccessPolicy } | { error: string } {
  const full = toolAccessPolicySchema.safeParse(raw);
  if (full.success) return { policy: full.data };
  const bare = cliToolPolicySchema.safeParse(raw);
  if (bare.success) return { policy: { cli: bare.data } };
  const meantFull = typeof raw === 'object' && raw !== null && ['cli', 'args', 'require_strong'].some(key => key in raw);
  return { error: (meantFull ? full : bare).error.message };
}

export function registerPolicyRoutes(
  app: FastifyInstance,
  tools: PolicyRouteTools,
  policyStore: PolicyStore,
  // CLI profiles, the same registry the loader and the passthrough use.
  cliProfiles: CliProfileRegistry,
  // Known profile names; scoped overrides are only accepted for these.
  profileNames: () => string[] = () => [],
): void {
  /** Resolve ?profile=: undefined = all profiles; null = rejected (reply sent). */
  function scopeOf(req: { query: unknown }, reply: FastifyReply): string | undefined | null {
    const raw = (req.query as Record<string, string | undefined> | undefined)?.profile;
    if (raw === undefined || raw === '') return undefined;
    if (!profileNames().includes(raw)) {
      reply.code(404).send({ error: { code: 'unknown_profile', message: `profile '${raw}' not found` } });
      return null;
    }
    return raw;
  }

  /** Per-tool policy summary (file, overrides, effective) for every tool. */
  app.get('/api/v1/policies', async (req, reply) => {
    const scope = scopeOf(req, reply);
    if (scope === null) return;
    const out = await Promise.all(tools.list().map(tool => policyStore.view(tool.name, scope)));
    reply.send({ data: out });
  });

  app.get<{ Params: { name: string } }>('/api/v1/policies/:name', async (req, reply) => {
    if (!tools.get(req.params.name)) { notFound(reply, `tool '${req.params.name}'`); return; }
    const scope = scopeOf(req, reply);
    if (scope === null) return;
    reply.send({ data: await policyStore.view(req.params.name, scope) });
  });

  app.put<{
    Params: { name: string };
    Body: { policy: unknown };
  }>('/api/v1/policies/:name', async (req, reply) => {
    const name = req.params.name;
    if (!tools.get(name)) { notFound(reply, `tool '${name}'`); return; }
    const scope = scopeOf(req, reply);
    if (scope === null) return;
    const parsed = toolAccessPolicySchema.safeParse(req.body?.policy);
    if (!parsed.success) { invalidPolicy(reply, parsed.error.message); return; }
    // The audit author is the authenticated admin, never a body field: a
    // client-supplied `updated_by` would let any token holder forge it.
    const updatedBy = req.adminIdentity ?? null;
    try {
      if (scope) await policyStore.setProfileOverride(name, scope, parsed.data, updatedBy);
      else await policyStore.setOverride(name, parsed.data, updatedBy);
    } catch (err) {
      if (err instanceof AccessPolicyError || err instanceof PolicyCompileError) {
        invalidPolicy(reply, err.message);
        return;
      }
      throw err;
    }
    reply.send({ data: await policyStore.view(name, scope) });
  });

  app.delete<{ Params: { name: string } }>('/api/v1/policies/:name', async (req, reply) => {
    const name = req.params.name;
    if (!tools.get(name)) { notFound(reply, `tool '${name}'`); return; }
    const scope = scopeOf(req, reply);
    if (scope === null) return;
    const existed = scope
      ? await policyStore.deleteProfileOverride(name, scope)
      : await policyStore.deleteOverride(name);
    reply.send({ data: { cleared: existed, ...await policyStore.view(name, scope) } });
  });

  /**
   * Dry-run an argv of a cli_passthrough tool against its policy: the effective
   * one for ?profile=, or a caller-supplied inline policy ("preview before
   * save"), which may be a bare cli policy or a full access policy and has to
   * pass the check of a save. The reply has `ok` (it would run now) and
   * `decision`: allow, approval or deny.
   */
  app.post<{
    Params: { name: string };
    Body: { argv: unknown; policy?: unknown };
  }>('/api/v1/policies/:name/dry-run', async (req, reply) => {
    const found = tools.get(req.params.name);
    if (!found || found.type !== 'cli_passthrough') {
      notFound(reply, `cli_passthrough '${req.params.name}'`);
      return;
    }
    const tool = found as CliPassthroughToolConfig;
    const scope = scopeOf(req, reply);
    if (scope === null) return;
    const argv = req.body?.argv;
    if (!Array.isArray(argv) || !argv.every(a => typeof a === 'string')) {
      reply.code(400).send({ error: { code: 'invalid_argv', message: "'argv' must be string[]" } });
      return;
    }

    try {
      let access: ToolAccessPolicy | undefined;
      if (req.body?.policy !== undefined) {
        const read = readPolicy(req.body.policy);
        if ('error' in read) { invalidPolicy(reply, read.error); return; }
        access = read.policy;
        policyStore.validate(tool.name, access);
      } else {
        access = await policyStore.effective(tool.name, scope);
      }
      const profile = cliProfiles.profileFor(tool.command);
      const compiled = compilePolicy(access?.cli, {
        profile,
        knownSubcommands: tool.known_subcommands,
        flags: { value_flags: tool.value_flags, boolean_flags: tool.boolean_flags },
      });
      reply.send({ data: previewCall(`${tool.name}__run`, argv as string[], compiled, profile, access?.args) });
    } catch (err) {
      if (err instanceof AccessPolicyError || err instanceof PolicyCompileError) { invalidPolicy(reply, err.message); return; }
      throw err;
    }
  });
}
