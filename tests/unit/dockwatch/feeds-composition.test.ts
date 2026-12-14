import { describe, expect, it } from 'vitest';
import { buildFeedProviders } from '../../../src/dockwatch-feeds.js';

const f = (() => Promise.resolve(new Response('[]'))) as never;

describe('buildFeedProviders', () => {
  it('builds certpl without secrets', () => {
    const b = buildFeedProviders([{ type: 'certpl', base_url: 'https://hole.cert.pl/' }], {}, f);
    expect(b.providers.map((p) => p.source)).toEqual(['certpl:domains']);
    expect(b.secrets).toEqual([]);
  });
  it('skips urlhaus without a key and registers the key for redaction when present', () => {
    const cfg = [{ type: 'urlhaus' as const, base_url: 'https://urlhaus-api.abuse.ch', auth_key_env: 'K' }];
    expect(buildFeedProviders(cfg, {}, f).providers).toEqual([]);
    const b = buildFeedProviders(cfg, { K: 'k-123' }, f);
    expect(b.providers.map((p) => p.source)).toEqual(['urlhaus:hosts']);
    expect(b.secrets).toEqual(['k-123']);
  });
});
