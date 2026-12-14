import { describe, expect, it } from 'vitest';
import { buildFeedProviders } from '../../../src/dockwatch-feeds.js';

const f = (() => Promise.resolve(new Response('[]'))) as never;
const none = { urlhaus: async () => undefined };
const list = (s: readonly string[] | (() => readonly string[])): readonly string[] => (typeof s === 'function' ? s() : s);

describe('buildFeedProviders', () => {
  it('builds certpl without secrets', () => {
    const b = buildFeedProviders([{ type: 'certpl', base_url: 'https://hole.cert.pl/' }], none, f);
    expect(b.providers.map((p) => p.source)).toEqual(['certpl:domains']);
    expect(list(b.secrets)).toEqual([]);
  });
  it('builds urlhaus even with no key resolved (the key is looked up at fetch time)', () => {
    const cfg = [{ type: 'urlhaus' as const, base_url: 'https://urlhaus-api.abuse.ch', auth_key_env: 'K' }];
    expect(buildFeedProviders(cfg, none, f).providers.map((p) => p.source)).toEqual(['urlhaus:hosts']);
  });
});
