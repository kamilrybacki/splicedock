import { describe, expect, it } from 'vitest';
import type { ToolConfig } from '../../../src/config/types.js';
import { toolSchema } from '../../../src/config/schema.js';
import { effectOf } from '../../../src/services/mcp/adapters/express/effect.js';
import { useBuiltinCliProfiles } from '../../helpers/cli-profiles.js';

useBuiltinCliProfiles();

const effect = (definition: object, tool: string, args: Record<string, unknown> = {}) => {
  const config = toolSchema.parse(definition) as ToolConfig;
  const strings = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)]));
  return effectOf({ id: tool, driver: config.type, source: 'file', config, mcpDef: { name: tool, inputSchema: { type: 'object' } } }, tool, args, strings);
};
const http = (more: object) => ({ type: 'http', name: 'a', namespace: 'web', description: 'a', method: 'GET', url: 'https://example.com', ...more });
const cli = (more: object) => ({ type: 'cli', name: 'a', namespace: 'ops', description: 'a', command: 'kubectl', args: ['get', '{kind}'], params: [{ name: 'kind', in: 'body', required: true }], ...more });
const run = (more: object) => ({ type: 'cli_passthrough', name: 'gh', description: 'a', command: 'gh', ...more });

describe('effectOf', () => {
  it.each([
    [{}, false], [{ method: 'POST' }, true], [{ method: 'DELETE' }, true], [{ method: 'POST', read_only: true }, false], [{ read_only: false }, true],
  ])('goes by the method of an http tool, unless its definition says more: %j', (more, changes) => {
    expect(effect(http(more), 'web__a')).toEqual({ changes, outsideText: false });
  });

  it('knows from the definition of a tool that it brings text from outside', () => {
    expect(effect(http({ outside_text: true }), 'web__a')).toEqual({ changes: false, outsideText: true });
    expect(effect(cli({ outside_text: true }), 'ops__a', { kind: 'pods' })).toEqual({ changes: false, outsideText: true });
  });

  it('looks a fixed command up with its arguments', () => {
    expect(effect(cli({}), 'ops__a', { kind: 'pods' })).toEqual({ changes: false, outsideText: false });
    expect(effect(cli({ args: ['delete', '{kind}'] }), 'ops__a', { kind: 'pods' })).toMatchObject({ changes: true });
    expect(effect(cli({ command: 'dig' }), 'ops__a', { kind: 'pods' })).toMatchObject({ changes: true });
    expect(effect(cli({ command: 'dig', read_only: true }), 'ops__a', { kind: 'pods' })).toMatchObject({ changes: false });
    expect(effect(cli({ read_only: false }), 'ops__a', { kind: 'pods' })).toMatchObject({ changes: true });
  });

  it('looks up what an agent wants to run, and takes what gh prints for text from outside', () => {
    expect(effect(run({}), 'gh__run', { args: ['issue', 'list'] })).toEqual({ changes: false, outsideText: true });
    expect(effect(run({}), 'gh__run', { args: ['issue', 'create'] })).toEqual({ changes: true, outsideText: true });
    expect(effect(run({ outside_text: false }), 'gh__run', { args: ['issue', 'list'] })).toEqual({ changes: false, outsideText: false });
    expect(effect(run({ name: 'k', command: 'kubectl' }), 'k__run', { args: ['get', 'pods'] })).toEqual({ changes: false, outsideText: false });
    expect(effect(run({ name: 'jq', command: 'jq', read_only: true }), 'jq__run', { args: ['.'] })).toEqual({ changes: false, outsideText: false });
    // Such a call is refused anyway, but nobody should have to rely on that.
    expect(effect(run({}), 'gh__run', { args: 'issue list' })).toMatchObject({ changes: true });
    expect(effect(run({}), 'gh__help', { subcommand: 'issue' })).toEqual({ changes: false, outsideText: false });
  });

  it('leaves the tools of a server to its review, and the text to the configuration if that says something', () => {
    const server = (more: object = {}) => ({ type: 'mcp_proxy', name: 'docs__eu', service_dns: 'docs.example', ...more });
    expect(effect(server(), 'docs__eu__get__page')).toEqual({ server: { subjectKey: 'mcp_proxy:docs__eu', tool: 'get__page' } });
    expect(effect(server({ outside_text: false }), 'docs__eu__read')).toEqual({ outsideText: false, server: { subjectKey: 'mcp_proxy:docs__eu', tool: 'read' } });
  });
});
