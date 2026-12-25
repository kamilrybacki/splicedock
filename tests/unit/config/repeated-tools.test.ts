import { describe, expect, it, vi } from 'vitest';
import { logger } from '../../../src/common/logger.js';
import { parseConfig } from '../../../src/config-file.js';

const http = (namespace: string, name: string, url: string) => `
  - { type: http, namespace: ${namespace}, name: ${name}, description: x, method: GET, url: "https://api.example/${url}" }`;
const mcp = (name: string, port: number) => `
  - { type: mcp_proxy, name: ${name}, service_dns: 127.0.0.1, port: ${port} }`;
const cli = (name: string) => `
  - { type: cli_passthrough, name: ${name}, description: x, command: /bin/echo }`;

function load(...tools: string[]): { names: string[]; repeated: unknown } {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    const config = parseConfig(`server: { consent: { enabled: false }, cli_whitelist: [/bin/echo] }\nprofiles: { default: { tools: ["*"] } }\ntools:${tools.join('')}\n`, {});
    const line = warn.mock.calls.find(([message]) => message === 'config tools share a name, the last one is used');
    return {
      names: config.tools.map((tool) => `${tool.type} ${tool.name} ${tool.type === 'http' ? tool.url : tool.type === 'mcp_proxy' ? tool.port : ''}`.trim()),
      repeated: line?.[1],
    };
  } finally {
    warn.mockRestore();
  }
}

describe('tools with the same name', () => {
  it('uses the last one and says so', () => {
    expect(load(http('a', 'x', 'one'), http('a', 'x', 'two'), mcp('up', 1), mcp('up', 2), cli('git'), cli('git'))).toEqual({
      names: ['http x https://api.example/two', 'mcp_proxy up 2', 'cli_passthrough git'],
      repeated: { names: ['a__x', 'up__*', 'git__help', 'git__run'] },
    });
  });

  it('keeps an entry of which only one name is taken', () => {
    expect(load(cli('git'), http('git', 'run', 'x'))).toEqual({
      names: ['cli_passthrough git', 'http run https://api.example/x'], repeated: { names: ['git__run'] },
    });
  });

  it('says nothing about names that differ', () => {
    expect(load(http('a', 'x', '1'), http('b', 'x', '2'), mcp('up', 1), http('up', 'x', '3'))).toMatchObject({ repeated: undefined });
  });
});
