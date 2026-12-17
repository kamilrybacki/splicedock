import { describe, expect, it, vi } from 'vitest';
import { createMcpManifestJudge } from '../../src/create-mcp-manifest-judge.js';
import type { SkillsJudgeConfig } from '../../src/services/code-mode/judge.js';
import type { ManifestJudge } from '../../src/services/mcp-guard/assessment.js';
import { LIMITS } from '../../src/services/mcp-guard/policy/index.js';

type Subject = Parameters<ManifestJudge>[0];

const config: SkillsJudgeConfig = {
  baseUrl: 'https://judge.invalid/v1', model: 'fixture', timeoutMs: 200, maxChars: 2000, apiKey: 'fake-bearer-fixture',
};
const keyless: SkillsJudgeConfig = { baseUrl: config.baseUrl, model: config.model, timeoutMs: config.timeoutMs, maxChars: config.maxChars, apiKey: undefined };
const misleading = { id: 'misleading', name: 'Misleading', prompt: 'Check the purpose', severity: 'medium', enabled: true } as const;
const exfil = { id: 'exfil', name: 'Exfiltration', prompt: 'Look for data egress', severity: 'high', enabled: true } as const;
const dormant = { id: 'dormant', name: 'Dormant', prompt: 'Switched off', severity: 'low', enabled: false } as const;

const subject: Subject = {
  manifest: { tools: [{ name: 'alpha' }, { name: 'beta' }], prompts: [] },
  subjectDigest: 'digest-fixture',
  policy: { enabled: true, required: false, criteria: [misleading, exfil, dormant], cacheTtlMs: 60_000 },
};

const chat = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
const verdict = (flags: unknown) => chat(JSON.stringify({ flags }));
const flag = (tool: string, criterion: string, reason = 'looks odd') => ({ tool, criterion, reason });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The chat messages of the first outbound judge request. */
function sentMessages(init: RequestInit | undefined): { system: string; user: string } {
  if (typeof init?.body !== 'string') throw new Error('expected a string request body');
  const body: unknown = JSON.parse(init.body);
  const messages = isRecord(body) ? body.messages : undefined;
  if (!Array.isArray(messages)) throw new Error('expected chat messages');
  const text = (index: number): string => {
    const entry: unknown = messages[index];
    const content = isRecord(entry) ? entry.content : undefined;
    if (typeof content !== 'string') throw new Error('expected message content');
    return content;
  };
  return { system: text(0), user: text(1) };
}

function callOf(send: { mock: { calls: readonly (readonly [RequestInfo | URL, RequestInit?])[] } }, index = 0) {
  const call = send.mock.calls[index];
  if (!call) throw new Error(`no request #${index}`);
  return call[1];
}

const fetchStub = (make: () => Response | Promise<Response>) =>
  vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => make());

describe('manifest judge: when it declines to judge', () => {
  it.each([
    ['no criteria are configured', { ...subject.policy, criteria: undefined }],
    ['the criteria list is empty', { ...subject.policy, criteria: [] }],
    ['every criterion is disabled', { ...subject.policy, criteria: [dormant] }],
  ])('returns undefined without resolving a model when %s', async (_name, policy) => {
    const resolve = vi.fn(async () => config);
    const send = fetchStub(() => verdict([]));
    expect(await createMcpManifestJudge(resolve, send)({ ...subject, policy })).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a manifest with too many prompts before resolving the model', async () => {
    const resolve = vi.fn(async () => config);
    const send = fetchStub(() => verdict([]));
    const prompts = Array.from({ length: LIMITS.maxJudgeTools + 1 }, (_, i) => ({ name: `prompt-${i}` }));
    const judge = createMcpManifestJudge(resolve, send);
    expect(await judge({ ...subject, manifest: { tools: [{ name: 'alpha' }], prompts } })).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts a manifest exactly at the tool limit', async () => {
    const tools = Array.from({ length: LIMITS.maxJudgeTools }, (_, i) => ({ name: `tool-${i}` }));
    const send = fetchStub(() => verdict([]));
    const judge = createMcpManifestJudge(async () => config, send);
    expect(await judge({ ...subject, manifest: { tools, prompts: [] } })).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('honours a per-policy maxChars that is tighter than the default', async () => {
    const manifest = { tools: [{ name: 'alpha', description: 'd'.repeat(500) }], prompts: [] };
    const send = fetchStub(() => verdict([]));
    const judge = createMcpManifestJudge(async () => config, send);
    expect(await judge({ ...subject, manifest, policy: { ...subject.policy, maxChars: 100 } })).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(await judge({ ...subject, manifest })).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('treats a rejecting model resolver as no judge configured', async () => {
    const send = fetchStub(() => verdict([]));
    const judge = createMcpManifestJudge(async () => { throw new Error('vault down'); }, send);
    expect(await judge(subject)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('treats a resolver with no model as no judge configured', async () => {
    const send = fetchStub(() => verdict([]));
    const judge = createMcpManifestJudge(async () => undefined, send);
    expect(await judge(subject)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('manifest judge: transport failures', () => {
  it('returns undefined when the judge endpoint answers with an error status', async () => {
    const judge = createMcpManifestJudge(async () => config, fetchStub(() => new Response('nope', { status: 503 })));
    expect(await judge(subject)).toBeUndefined();
  });

  it('returns undefined when the request itself fails', async () => {
    const judge = createMcpManifestJudge(async () => config, async () => { throw new Error('socket hang up'); });
    expect(await judge(subject)).toBeUndefined();
  });

  it('returns undefined when the response body is not JSON', async () => {
    const judge = createMcpManifestJudge(async () => config, fetchStub(() => new Response('<html>')));
    expect(await judge(subject)).toBeUndefined();
  });
});

describe('manifest judge: reply parsing', () => {
  const unusable: readonly (readonly [string, () => Response])[] = [
    ['content is not a string', () => chat(42)],
    ['content is missing', () => new Response(JSON.stringify({ choices: [] }))],
    ['content is not JSON', () => chat('not json at all')],
    ['content is JSON null', () => chat('null')],
    ['flags is absent', () => chat(JSON.stringify({ verdict: 'fine' }))],
    ['flags is not an array', () => chat(JSON.stringify({ flags: 'alpha' }))],
    ['a flag is null', () => verdict([null])],
    ['a flag has no tool', () => verdict([{ criterion: 'misleading', reason: 'r' }])],
    ['a flag names a tool outside the manifest', () => verdict([flag('ghost', 'misleading')])],
    ['a flag has a non-string tool', () => verdict([{ tool: 7, criterion: 'misleading', reason: 'r' }])],
    ['a flag has no criterion', () => verdict([{ tool: 'alpha', reason: 'r' }])],
    ['a flag names an unknown criterion', () => verdict([flag('alpha', 'invented')])],
    ['a flag names a disabled criterion', () => verdict([flag('alpha', 'dormant')])],
    ['a flag has no reason', () => verdict([{ tool: 'alpha', criterion: 'misleading' }])],
    ['a flag has a non-string reason', () => verdict([{ tool: 'alpha', criterion: 'misleading', reason: { why: 1 } }])],
    ['one bad flag sits among good ones', () => verdict([flag('alpha', 'misleading'), flag('ghost', 'exfil')])],
  ];

  it.each(unusable)('is unavailable when %s', async (_name, make) => {
    const judge = createMcpManifestJudge(async () => config, fetchStub(make));
    expect(await judge(subject)).toBeUndefined();
  });

  it('distinguishes "no flags" (empty verdict) from "unavailable"', async () => {
    const judge = createMcpManifestJudge(async () => config, fetchStub(() => verdict([])));
    expect(await judge(subject)).toEqual([]);
  });

  it('drops duplicate (criterion, tool) pairs keeping the first reason, and sorts the result', async () => {
    const send = fetchStub(() => verdict([
      flag('beta', 'misleading', 'first beta'),
      flag('alpha', 'misleading', 'alpha reason'),
      flag('beta', 'exfil', 'exfil beta'),
      flag('beta', 'misleading', 'duplicate beta'),
    ]));
    const judge = createMcpManifestJudge(async () => config, send);
    expect(await judge(subject)).toEqual([
      { tool: 'beta', criterion: 'exfil', reason: 'exfil beta' },
      { tool: 'alpha', criterion: 'misleading', reason: 'alpha reason' },
      { tool: 'beta', criterion: 'misleading', reason: 'first beta' },
    ]);
  });

  it('scrubs the api key out of reasons and caps their length', async () => {
    const send = fetchStub(() => verdict([flag('alpha', 'misleading', `${config.apiKey} ${'y'.repeat(900)}`)]));
    const result = await createMcpManifestJudge(async () => config, send)(subject);
    expect(result).toHaveLength(1);
    expect(result?.[0].reason).toMatch(/^\[redacted\]/u);
    expect(result?.[0].reason).not.toContain(config.apiKey ?? '');
    expect(result?.[0].reason.length).toBeLessThanOrEqual(200);
  });

  it('still scrubs control characters when the judge has no api key', async () => {
    const send = fetchStub(() => verdict([flag('alpha', 'misleading', 'plain reason')]));
    expect(await createMcpManifestJudge(async () => keyless, send)(subject)).toEqual([
      { tool: 'alpha', criterion: 'misleading', reason: 'plain reason' },
    ]);
  });
});

describe('manifest judge: what is sent to the model', () => {
  it('lists only enabled criteria and frames the manifest between nonce markers', async () => {
    const send = fetchStub(() => verdict([]));
    await createMcpManifestJudge(async () => config, send)(subject);
    const { system, user } = sentMessages(callOf(send));
    expect(system).toContain('"misleading" (Misleading): Check the purpose');
    expect(system).toContain('"exfil" (Exfiltration): Look for data egress');
    expect(system).not.toContain('dormant');
    const nonce = /BEGIN_([0-9a-f]+)/u.exec(system)?.[1];
    expect(nonce).toHaveLength(32);
    expect(user.startsWith(`BEGIN_${nonce}\n`)).toBe(true);
    expect(user.endsWith(`\nEND_${nonce}`)).toBe(true);
  });

  it('sends tools and prompts in a canonical order whatever the manifest order', async () => {
    const sendA = fetchStub(() => verdict([]));
    const sendB = fetchStub(() => verdict([]));
    const forward = { tools: [{ name: 'alpha' }, { name: 'beta' }], prompts: [{ name: 'p1' }, { name: 'p2' }] };
    const reversed = { tools: [{ name: 'beta' }, { name: 'alpha' }], prompts: [{ name: 'p2' }, { name: 'p1' }] };
    await createMcpManifestJudge(async () => config, sendA)({ ...subject, manifest: forward });
    await createMcpManifestJudge(async () => config, sendB)({ ...subject, manifest: reversed });
    const strip = (user: string) => user.replace(/(BEGIN|END)_[0-9a-f]+/gu, '$1');
    expect(strip(sentMessages(callOf(sendB)).user)).toBe(strip(sentMessages(callOf(sendA)).user));
    expect(sentMessages(callOf(sendA)).user.indexOf('alpha')).toBeLessThan(sentMessages(callOf(sendA)).user.indexOf('beta'));
  });

  it('sends the bearer key only when one is configured', async () => {
    const withKey = fetchStub(() => verdict([]));
    await createMcpManifestJudge(async () => config, withKey)(subject);
    expect(new Headers(callOf(withKey)?.headers).get('authorization')).toBe(`Bearer ${config.apiKey}`);

    const withoutKey = fetchStub(() => verdict([]));
    await createMcpManifestJudge(async () => keyless, withoutKey)(subject);
    expect(new Headers(callOf(withoutKey)?.headers).has('authorization')).toBe(false);
  });

  it('refuses redirects and caps the request timeout at 15 seconds', async () => {
    const send = fetchStub(() => verdict([]));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await createMcpManifestJudge(async () => ({ ...config, timeoutMs: 120_000 }), send)(subject);
      expect(timeout).toHaveBeenCalledWith(15_000);
      expect(callOf(send)?.redirect).toBe('error');
    } finally {
      timeout.mockRestore();
    }
  });

  it('keeps a shorter configured timeout', async () => {
    const send = fetchStub(() => verdict([]));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await createMcpManifestJudge(async () => config, send)(subject);
      expect(timeout).toHaveBeenCalledWith(config.timeoutMs);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('manifest judge: verdict cache', () => {
  it('keys the cache on the model, so a different model is asked again', async () => {
    const send = fetchStub(() => verdict([]));
    let model = 'one';
    const judge = createMcpManifestJudge(async () => ({ ...config, model }), send);
    await judge(subject);
    await judge(subject);
    expect(send).toHaveBeenCalledTimes(1);
    model = 'two';
    await judge(subject);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('uses the default cache lifetime when the policy sets none', async () => {
    const send = fetchStub(() => verdict([]));
    let now = 0;
    const judge = createMcpManifestJudge(async () => config, send, () => now);
    const policy = { enabled: true, required: false, criteria: [misleading] };
    await judge({ ...subject, policy });
    now = LIMITS.defaultCacheTtlMs - 1;
    await judge({ ...subject, policy });
    expect(send).toHaveBeenCalledTimes(1);
    now = LIMITS.defaultCacheTtlMs + 1;
    await judge({ ...subject, policy });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
