import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGuardMasking } from '../../../src/create-guard-masking.js';
import { createSitoMasker, sitoVersion } from '../../../src/services/mcp-guard/adapters/sito/index.js';
import { maskResult } from '../../../src/services/mcp-guard/mask-result.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string): string => readFileSync(root + file, 'utf8');

let folder: string;
beforeAll(() => { folder = mkdtempSync(join(tmpdir(), 'splicedock-sito-')); });
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

/** A program that stands in for sito. */
function program(name: string, body: string): { command: string } {
  const command = join(folder, name);
  writeFileSync(command, `#!/bin/sh\n${body}\n`);
  chmodSync(command, 0o755);
  return { command };
}
const answer = (output: unknown): string => JSON.stringify({ hookSpecificOutput: { updatedToolOutput: output } });

describe('sito adapter', () => {
  it('sends the value as the answer of a tool and takes what comes back', async () => {
    const seen = join(folder, 'seen');
    const options = program('works', `[ "$1" = hook ] && cat > '${seen}' && echo '${answer({ a: '[secret]' })}'`);
    expect(await createSitoMasker(options).mask({ a: 'ż"\n' })).toEqual({ a: '[secret]' });
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toEqual({ hook_event_name: 'PostToolUse', tool_name: 'splicedock', tool_response: { a: 'ż"\n' } });
  });

  it('returns the same value if sito has nothing to say', async () => {
    const value = { a: 1 };
    expect(await createSitoMasker(program('silent', 'cat > /dev/null')).mask(value)).toBe(value);
  });

  it.each([
    ['fails', 'cat > /dev/null; exit 3', 'sito_exit_3'],
    ['says something else', 'cat > /dev/null; echo "{}"', 'sito_unexpected_answer'],
    ['writes too much', 'cat > /dev/null; head -c 20000000 /dev/zero', 'sito_output_too_large'],
  ])('rejects if it %s', async (name, body, reason) => {
    await expect(createSitoMasker(program(name.replaceAll(' ', '-'), body)).mask({ a: 1 })).rejects.toThrow(reason);
  });

  it('rejects if it takes too long, is missing, prints no JSON or does not read', async () => {
    await expect(createSitoMasker({ ...program('slow', 'exec sleep 5'), timeoutMs: 100 }).mask({})).rejects.toThrow('sito_timeout');
    await expect(createSitoMasker({ command: join(folder, 'missing') }).mask({})).rejects.toThrow('sito_spawn_failed');
    // Without a word of what was in the answer.
    await expect(createSitoMasker(program('babbles', 'cat > /dev/null; echo hello')).mask({})).rejects.toThrow(/^sito_unexpected_answer$/);
    await expect(createSitoMasker(program('deaf', 'exit 1')).mask({ a: 'x'.repeat(1_000_000) })).rejects.toThrow('sito_exit_1');
  });

  it('knows its version', async () => {
    expect(await sitoVersion(program('version', 'echo "sito 1.2.3"'))).toBe('1.2.3');
    expect(await sitoVersion(program('other', 'echo "something 1.2.3"'))).toBeNull();
    expect(await sitoVersion({ command: join(folder, 'missing') })).toBeNull();
  });
});

describe('createGuardMasking', () => {
  const log = () => ({ info: vi.fn(), warn: vi.fn() });

  it('says at the start that results are blocked if there is no sito', async () => {
    const lines = log();
    expect(await createGuardMasking(async () => true, lines, { command: join(folder, 'missing') })).toBeUndefined();
    expect(lines.warn).toHaveBeenCalledWith('mcp guard cannot mask secrets', expect.objectContaining({ reason: 'sito is not on the PATH' }));
  });

  it('logs a failure once a minute, and secrets in arguments without the arguments', async () => {
    const lines = log();
    let now = 0;
    const masking = await createGuardMasking(async () => true, lines, program('ok', 'echo "sito 1.2.3"'), () => now);
    for (now of [0, 1000, 59_000, 60_000]) masking?.onUnavailable?.('sito_timeout');
    expect(lines.warn).toHaveBeenCalledTimes(2);
    masking?.onOutboundSecret?.({ subjectKey: 'mcp_proxy:up', count: 2 });
    expect(lines.info).toHaveBeenLastCalledWith('mcp guard saw secrets in arguments', { subject: 'mcp_proxy:up', count: 2 });
  });
});

// CI installs it, so there it must not go unnoticed.
const installed = await sitoVersion();
describe.skipIf(installed === null && !process.env['CI'])('the real sito', () => {
  const word = ['kw7tz', '4mn'].join('');
  const key = ['q7Zr', 'K2mW9xTb', '4LpVn8Yc'].join('');
  const mask = async (result: Parameters<typeof maskResult>[0]) => {
    const masked = await maskResult(result, createSitoMasker());
    if (masked === null) throw new Error('a part of the result was lost');
    return masked;
  };

  it('is there in the version of the image', () => {
    expect(installed).toBe(/^ARG SITO_VERSION=(.*)$/m.exec(read('Dockerfile'))?.[1]);
  });

  it('masks what no pattern knows, and leaves pictures and ids alone', async () => {
    const picture = { type: 'image', data: Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * i * 31) % 251)).toString('base64'), mimeType: 'image/png' };
    const id = '0b2c9a4e-1f7d-4c2b-9e55-3a7d1c0f8b21';
    const { result, masked } = await mask({
      content: [{ type: 'text', text: `DB_PASSWORD=${word}\nPORT=5432\ncurl -u app:${word} https://example.com` }, picture],
      structuredContent: { env: { API_TOKEN: key }, id },
    });
    expect(masked).toBe(3);
    expect(JSON.stringify(result)).not.toContain(word);
    expect(JSON.stringify(result)).not.toContain(key);
    expect(result.content?.[1]).toEqual(picture);
    expect(result.structuredContent).toMatchObject({ id });
  });

  it('keeps JSON inside of a text valid', async () => {
    const { result } = await mask({ content: [{ type: 'text', text: JSON.stringify({ db: { password: 48151623, user: 'app' }, list: [word] }) }] });
    expect(JSON.parse(String(result.content?.[0]?.['text']))).toEqual({ db: { password: '[secret]', user: 'app' }, list: [word] });
  });

  it('masks a password from the environment of the gateway, wherever an upstream echoes it', async () => {
    vi.stubEnv('SOME_SERVICE_PASSWORD', word);
    try {
      expect((await mask({ content: [{ type: 'text', text: `you sent ${word}` }] })).result).toEqual({ content: [{ type: 'text', text: 'you sent [secret]' }] });
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('sito in the image', () => {
  it('is pinned with the same checksum as in CI, and checked before it is unpacked', () => {
    const [dockerfile, workflow] = [read('Dockerfile'), read('.github/workflows/ci.yml')];
    const version = /^ARG SITO_VERSION=(\d+\.\d+\.\d+)$/m.exec(dockerfile)?.[1];
    expect(version).toBeDefined();
    expect(workflow).toContain(`SITO_VERSION: ${version}`);
    const sums = [...dockerfile.matchAll(/s_sha=([0-9a-f]{64})/g)].map(match => match[1] ?? '');
    expect(sums).toHaveLength(2);
    expect(workflow).toContain(sums[0]);
    for (const file of [dockerfile, workflow]) expect(file.indexOf('sha256sum --check --strict', file.indexOf('sito-'))).toBeLessThan(file.indexOf('./sito'));
  });
});
