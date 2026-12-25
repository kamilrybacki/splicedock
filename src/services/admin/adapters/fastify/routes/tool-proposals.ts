// Admin API routes for reviewing agent-proposed runtime tool drafts.
//
// Security invariant:
// - Proposals requiring authentication (authRequirement !== null) CANNOT be 1-click approved
//   directly via POST /:id/approve; the operator MUST open `/admin/tools/new?proposal=<id>`,
//   verify the configuration, and manually supply `env:`/`vault:` references before saving.

import type { FastifyInstance } from 'fastify';
import { toolSchema } from '../../../../../config/schema.js';
import type { ToolConfig } from '../../../../../config/types.js';
import type { InvalidationPublisher } from '../../../../../contracts/outbound/invalidation/bus.js';
import type { SplicedockStore } from '../../../../database/adapters/store.js';
import type { ToolDefinitions } from '../../../../tools/base.js';
import type { RegistryEntry, ToolRegistry } from '../../../../tools/registry.js';
import { rowToToolProposalView } from '../../../../tools/adapters/proposals.js';
import type { McpUpstreamManager } from '../../../../upstreams/base.js';
import { isUpstreamHostAllowed } from '../../../../upstreams/mcp/allowlist.js';

export interface ToolProposalRoutesDeps {
  readonly store: SplicedockStore;
  readonly toolRegistry: ToolRegistry;
  readonly toolService: ToolDefinitions;
  readonly mcpUpstreams?: McpUpstreamManager;
  readonly cliWhitelist?: readonly string[];
  readonly mcpUpstreamAllowlist?: readonly string[];
  readonly invalidation?: InvalidationPublisher;
}

function err(
  reply: { code(n: number): { send(b: unknown): unknown } },
  code: number,
  c: string,
  message: string,
) {
  return reply.code(code).send({ error: { code: c, message } });
}

async function alreadyDecided(
  reply: { code(n: number): { send(b: unknown): unknown } },
  deps: ToolProposalRoutesDeps,
  id: string,
) {
  const now = await deps.store.getToolProposal(id);
  return err(reply, 409, 'already_decided', `Proposal '${id}' is already ${now?.status ?? 'decided'}`);
}

export function registerToolProposalRoutes(app: FastifyInstance, deps: ToolProposalRoutesDeps): void {
  app.get('/api/v1/tool-proposals', async (req, reply) => {
    const rawStatus = (req.query as Record<string, string>)['status'];
    if (
      rawStatus !== undefined &&
      rawStatus !== 'pending' &&
      rawStatus !== 'approved' &&
      rawStatus !== 'rejected'
    ) {
      return err(reply, 400, 'bad_request', "status must be 'pending', 'approved', or 'rejected'");
    }
    const rows = await deps.store.listToolProposals(rawStatus ? { status: rawStatus } : {});
    return reply.send({ data: rows.map(rowToToolProposalView) });
  });

  app.get<{ Params: { id: string } }>('/api/v1/tool-proposals/:id', async (req, reply) => {
    const row = await deps.store.getToolProposal(req.params.id);
    if (!row) return err(reply, 404, 'not_found', `Proposal '${req.params.id}' not found`);
    return reply.send({ data: rowToToolProposalView(row) });
  });

  app.post<{ Params: { id: string } }>('/api/v1/tool-proposals/:id/approve', async (req, reply) => {
    const row = await deps.store.getToolProposal(req.params.id);
    if (!row) return err(reply, 404, 'not_found', `Proposal '${req.params.id}' not found`);
    if (row.status !== 'pending') {
      return err(reply, 409, 'already_decided', `Proposal '${row.id}' is already ${row.status}`);
    }
    const view = rowToToolProposalView(row);
    if (view.authRequirement && view.authRequirement.type !== 'none') {
      return err(
        reply,
        400,
        'credentials_required',
        `This proposal requires ${view.authRequirement.type} credentials. Open /admin/tools/new?proposal=${encodeURIComponent(row.id)} to supply env:/vault: references and save.`,
      );
    }

    const parsed = toolSchema.safeParse(view.config);
    if (!parsed.success) {
      return err(reply, 422, 'validation_error', 'Stored proposal config failed schema validation');
    }
    const cfg = parsed.data as ToolConfig;
    const actor = req.adminIdentity ?? 'admin-ui';
    let undo: () => Promise<unknown>;

    if (cfg.type === 'mcp_proxy') {
      const { mcpUpstreams } = deps;
      if (!mcpUpstreams) {
        return err(reply, 503, 'unavailable', 'MCP upstream manager is not enabled on this gateway');
      }
      if (!isUpstreamHostAllowed(cfg.service_dns, deps.mcpUpstreamAllowlist ?? [])) {
        return err(reply, 403, 'host_not_allowed', `Host '${cfg.service_dns}' is not in server.mcp_upstream_allowlist`);
      }
      if (mcpUpstreams.has(cfg.name)) {
        return err(reply, 409, 'conflict', `Upstream '${cfg.name}' already exists`);
      }
      if (!(await mcpUpstreams.upsert(cfg))) {
        return err(reply, 409, 'conflict', `A tool is called '${cfg.name}' already`);
      }
      undo = () => mcpUpstreams.remove(cfg.name);
      await deps.invalidation?.publish('tools', cfg.name);
    } else if (cfg.type === 'http' || cfg.type === 'cli') {
      if (cfg.type === 'cli') {
        const wl = deps.cliWhitelist ?? [];
        if (wl.length === 0 || !wl.includes(cfg.command)) {
          return err(reply, 400, 'bad_request', `CLI command '${cfg.command}' is not in server.cli_whitelist`);
        }
      }
      const id = `${cfg.namespace}__${cfg.name}`;
      if (deps.toolRegistry.getTool(id)) {
        return err(reply, 409, 'conflict', `Tool '${id}' already exists`);
      }
      const mcpDef =
        cfg.type === 'http'
          ? deps.toolService.buildMcpDefForHttpTool(cfg)
          : deps.toolService.buildMcpDefForCliTool(cfg);
      const entry: RegistryEntry = { id, driver: cfg.type, source: 'runtime', config: cfg, mcpDef };
      if (!(await deps.store.upsertRuntimeTool(id, cfg.type, cfg, actor))) {
        return err(reply, 409, 'conflict', `An MCP server is called '${id}' already`);
      }
      deps.toolRegistry.addRuntimeTool(entry);
      undo = async () => { await deps.store.deleteRuntimeTool(id); deps.toolRegistry.removeTool(id); };
      await deps.invalidation?.publish('tools', id);
    } else {
      return err(reply, 400, 'bad_request', 'cli_passthrough proposals are not supported');
    }

    // The UPDATE only matches a still-pending row: if a concurrent request
    // decided it first, report that instead of a success that wrote nothing.
    if (!await deps.store.resolveToolProposal(row.id, 'approved', actor, Date.now(), 'Approved via Admin UI')) {
      if ((await deps.store.getToolProposal(row.id))?.status === 'rejected') {
        await undo();
        await deps.invalidation?.publish('tools', row.tool_id);
      }
      return alreadyDecided(reply, deps, row.id);
    }
    return reply.send({ ok: true, id: row.id, toolId: view.toolId, status: 'approved' });
  });

  app.post<{ Params: { id: string } }>('/api/v1/tool-proposals/:id/complete', async (req, reply) => {
    const row = await deps.store.getToolProposal(req.params.id);
    if (!row) return err(reply, 404, 'not_found', `Proposal '${req.params.id}' not found`);
    if (row.status !== 'pending') {
      return reply.send({ ok: true, id: row.id, status: row.status });
    }
    const actor = req.adminIdentity ?? 'admin-ui';
    if (!await deps.store.resolveToolProposal(row.id, 'approved', actor, Date.now(), 'Saved via Add Tool wizard')) {
      // Idempotent like the non-pending branch above: echo the decided status.
      const now = await deps.store.getToolProposal(row.id);
      return reply.send({ ok: true, id: row.id, status: now?.status ?? 'approved' });
    }
    return reply.send({ ok: true, id: row.id, status: 'approved' });
  });

  app.post<{ Params: { id: string }; Body: { note?: string } }>('/api/v1/tool-proposals/:id/reject', async (req, reply) => {
    const row = await deps.store.getToolProposal(req.params.id);
    if (!row) return err(reply, 404, 'not_found', `Proposal '${req.params.id}' not found`);
    if (row.status !== 'pending') {
      return err(reply, 409, 'already_decided', `Proposal '${row.id}' is already ${row.status}`);
    }
    const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 400) : null;
    const actor = req.adminIdentity ?? 'admin-ui';
    if (!await deps.store.resolveToolProposal(row.id, 'rejected', actor, Date.now(), rawNote || null)) {
      return alreadyDecided(reply, deps, row.id);
    }
    return reply.send({ ok: true, id: row.id, status: 'rejected' });
  });
}
