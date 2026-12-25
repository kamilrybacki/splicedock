import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLogSink } from '../../../src/common/logger.js';
import { parseConfig } from '../../../src/config-file.js';

const lines: string[] = [];
beforeEach(() => { lines.length = 0; setLogSink(line => lines.push(line)); });
afterEach(() => setLogSink(() => {}));

const ignored = (yaml: string): unknown => {
  parseConfig(yaml, {});
  const line = lines.find(l => l.includes('config keys ignored'));
  return line === undefined ? undefined : (JSON.parse(line) as { keys: string[] }).keys;
};

describe('config keys that the schema does not know', () => {
  it('names a policy key that was put on the tool, where it has no effect', () => {
    expect(ignored(`
tools:
  - { type: cli_passthrough, name: gh, description: gh, command: gh, require_strong: true }
`)).toEqual(['tools.gh.require_strong']);
  });

  it('names misspelt keys at every depth, also in a list entry without a name', () => {
    expect(ignored(`
colour: red
mcp_guard:
  enabledd: true
  feeds: [{ type: certpl, urll: x }]
tools:
  - type: http
    name: send
    namespace: pay
    description: Send
    method: POST
    url: https://pay.example.com/send
    params: [{ name: amount, in: body, requird: true }]
`)).toEqual(['colour', 'mcp_guard.enabledd', 'mcp_guard.feeds[0].urll', 'tools.send.params.amount.requird']);
  });

  it('names a setting that no version has used, and still loads it', () => {
    expect(ignored('server: { consent: { enabled: false, min_human_latency_ms: 500 } }')).toEqual(['server.consent.min_human_latency_ms']);
  });

  it('says nothing about names that the operator chooses, or a config without unknown keys', () => {
    expect(ignored(`
tools:
  - { type: cli_passthrough, name: gh, description: gh, command: gh, env: [GH_TOKEN, { name: GH_HOST, from: 'env:HOST' }] }
policy_defaults: { gh: { require_strong: true, cli: { approval_subcommands: [pr] } } }
profiles: { coding: { tools: ['gh__*'], policy: { gh: { cli: { max_args: 3 } } } } }
`)).toBeUndefined();
  });
});
