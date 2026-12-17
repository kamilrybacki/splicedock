import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpProxyToolConfig } from '../../../src/config/types.js';
import { buildMcpServer } from '../../../src/services/mcp/adapters/express/server.js';
import { ProfileService } from '../../../src/services/profiles/base.js';
import { ProfileRegistry } from '../../../src/services/profiles/registry.js';
import { ToolRegistry } from '../../../src/services/tools/registry.js';
import { unusedBroker } from '../../helpers/broker.js';
import { mcpProxyTool } from '../../helpers/config.js';

const RESULT_FILES = { dir: '/workspace/splicedock-results', max_bytes: 1024, max_total_bytes: 4096 };

function proxyConfig(name: string, withResultFiles: boolean): McpProxyToolConfig {
  return mcpProxyTool({
    name,
    service_dns: `${name}.default.svc.cluster.local`,
    port: 8000,
    refresh_interval_ms: 600_000,
    ...(withResultFiles ? { result_files: RESULT_FILES } : {}),
  });
}

function entry(config: McpProxyToolConfig, tool: string) {
  const id = `${config.name}__${tool}`;
  return {
    id,
    driver: 'mcp_proxy' as const,
    source: 'file' as const,
    config,
    mcpDef: { name: id, description: id, inputSchema: { type: 'object' as const } },
  };
}

const withFiles = proxyConfig('compool', true);
const plain = proxyConfig('plain', false);

const tools = new ToolRegistry();
tools.addFileTool(entry(withFiles, 'download_artifact'));
tools.addFileTool(entry(plain, 'search'));

const profiles = new ProfileRegistry();
profiles.addRuntimeProfile('spills', { tools: ['compool__*'] });
profiles.addRuntimeProfile('quiet', { tools: ['plain__*'] });
profiles.addRuntimeProfile('both', { tools: ['plain__*', 'compool__download_artifact'] });
const service = new ProfileService(profiles, tools);

/** Runs a real `initialize` and returns the server `instructions` the client sees. */
async function instructionsFor(profile: string, configs: McpProxyToolConfig[] | undefined): Promise<string | undefined> {
  const server = buildMcpServer(
    profile, service, new Map(), tools, [], configs, undefined, undefined, undefined,
    unusedBroker(),
  );
  const client = new Client({ name: 'limits-wiring-test', version: '1' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return client.getInstructions();
  } finally {
    await client.close();
    await server.close();
  }
}

describe('initialize instructions carry the result-files limit', () => {
  it('tells a profile holding a result_files tool that result files are not readable', async () => {
    const text = await instructionsFor('spills', [withFiles, plain]);
    expect(text).toContain('splicedock.result_file');
    expect(text).toContain('size_bytes');
  });

  it('says nothing to a profile whose tools have no result_files', async () => {
    expect(await instructionsFor('quiet', [withFiles, plain])).toBeUndefined();
  });

  it('says it once to a profile that mixes both kinds of tool', async () => {
    const text = (await instructionsFor('both', [withFiles, plain])) ?? '';
    expect(text.match(/splicedock\.result_file/g)).toHaveLength(1);
  });

  it('says nothing when no proxy configs are passed', async () => {
    expect(await instructionsFor('spills', undefined)).toBeUndefined();
  });
});
