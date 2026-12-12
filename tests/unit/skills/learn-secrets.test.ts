// ADR 0015 slice 2: hard secrets are rejected (rule id + file + line only, never
// the matched text); soft findings are flagged for the reviewer. Secret-shaped
// values are assembled at runtime so no literal credential lives in the repo.

import { describe, expect, it } from 'vitest';
import { scanLearnSecrets } from '../../../src/services/skills/learn-secrets.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const scan = (content: string, file = 'SKILL.md') => scanLearnSecrets([{ path: file, bytes: enc(content) }]);

const awsKey = 'AKIA' + 'X'.repeat(16);
const ghToken = 'ghp_' + 'a1B2'.repeat(9);
const pem = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
const jwt = ['eyJ' + 'a'.repeat(20), 'eyJ' + 'b'.repeat(20), 'c'.repeat(24)].join('.');
const slack = 'xoxb-' + '1'.repeat(12) + '-' + 'a'.repeat(12);

describe('hard secrets', () => {
  it.each([
    ['aws-access-key', `key is ${awsKey}`],
    ['github-token', `token ${ghToken}`],
    ['private-key', `${pem}\nMIIB`],
    ['jwt', `Bearer ${jwt}`],
    ['slack-token', `use ${slack}`],
    ['secret-assignment', `password = ${'hunter' + '2'.repeat(6)}`],
    ['secret-assignment', `API_KEY: "${'k'.repeat(24)}"`],
    ['url-credentials', `https://user:${'p'.repeat(10)}@example.com/x`],
  ])('detects %s and reports rule, file and line only', (ruleId, content) => {
    const result = scan(`line one\n${content}\nline three`, 'notes.md');
    expect(result.hard).toEqual([expect.objectContaining({ ruleId, file: 'notes.md', line: 2 })]);
    expect(JSON.stringify(result)).not.toContain(awsKey);
    expect(JSON.stringify(result)).not.toContain(ghToken);
    expect(JSON.stringify(result)).not.toContain('hunter');
    expect(JSON.stringify(result)).not.toContain(jwt);
  });

  it('never echoes the matched text in any field', () => {
    const result = scan(`x ${awsKey} y`);
    for (const hit of result.hard) expect(Object.keys(hit).sort()).toEqual(['file', 'line', 'ruleId']);
  });

  it('does not flag sha256 digests, git commit hashes or UUIDs', () => {
    const sha = 'sha256:' + 'ab12'.repeat(16);
    const commit = 'commit ' + 'c0ffee1'.repeat(5) + '12345';
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    const result = scan(`${sha}\n${commit}\n${uuid}\npassword: use the vault\ntoken budget is large`);
    expect(result.hard).toEqual([]);
  });

  it('does not flag prose or placeholders around secret words', () => {
    const result = scan('Never paste a password into chat.\napi_key = <your-key>\nsecret: ${SECRET}\ntoken = $TOKEN');
    expect(result.hard).toEqual([]);
  });

  it('reports each hit on its own line', () => {
    const result = scan(`${awsKey}\nok\n${ghToken}`);
    expect(result.hard.map((h) => h.line)).toEqual([1, 3]);
  });
});

describe('soft findings', () => {
  it.each([
    ['private-ip', 'host 192.168.1.20 is up'],
    ['private-ip', 'host 10.1.2.3 is up'],
    ['internal-hostname', 'see grafana.internal for it'],
    ['internal-hostname', 'open vault.lan/ui'],
    ['email-address', 'mail someone@example.org'],
    ['home-path', 'cd /home/alice/projects'],
    ['home-path', 'cd /Users/bob/work'],
  ])('flags %s without rejecting', (ruleId, content) => {
    const result = scan(content);
    expect(result.hard).toEqual([]);
    expect(result.soft).toEqual([expect.objectContaining({ ruleId, file: 'SKILL.md', line: 1, severity: 'medium' })]);
  });

  it('keeps matched text out of soft findings too', () => {
    const result = scan('mail someone@example.org');
    expect(JSON.stringify(result)).not.toContain('someone@example.org');
    expect(result.soft[0]?.excerpt).toBe('');
  });

  it('returns nothing for clean text', () => {
    expect(scan('# Title\nPlain steps.\n')).toEqual({ hard: [], soft: [] });
  });
});
