import { logger } from './common/logger.js';
import type { InvalidationPublisher } from './contracts/outbound/invalidation/bus.js';
import type { RuntimeSettingsRepository } from './contracts/outbound/runtime-settings.js';
import type { DockwatchPolicyPorts } from './services/admin/adapters/fastify/web/types.js';
import { CODE_MODE_POLICY_LIMITS, createCodeModePolicyStore } from './services/code-mode/judge-policy.js';
import { BUILTIN_CATALOG, createMcpPolicyStore, LIMITS } from './services/mcp-guard/policy/index.js';

export function createDockwatchPolicyPorts(options: {
  readonly repo: RuntimeSettingsRepository;
  readonly bus: InvalidationPublisher;
  readonly reload: () => Promise<unknown>;
}): DockwatchPolicyPorts {
  const mcp = createMcpPolicyStore(options.repo);
  const codeMode = createCodeModePolicyStore(options.repo);

  async function applied() {
    try {
      await options.bus.publish('mcp-guard');
    } catch {
      logger.warn('Dockwatch policy invalidation failed');
    }
    void options.reload().catch(() => logger.warn('Dockwatch policy reload failed'));
  }

  return {
    mcp: {
      get: async () => ({ ...await mcp.load(), builtins: BUILTIN_CATALOG, limits: LIMITS }),
      async save(input, actor) {
        const result = await mcp.save(input, actor);
        if (result.ok) await applied();
        return result;
      },
    },
    codeMode: {
      get: async () => ({ ...await codeMode.load(), limits: CODE_MODE_POLICY_LIMITS }),
      async save(input, actor) {
        const result = await codeMode.save(input, actor);
        if (result.ok) await applied();
        return result;
      },
    },
  };
}
