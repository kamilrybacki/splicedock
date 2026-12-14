import { describe, expect, it } from 'vitest';
import { createSourceRequirements } from '../../../src/dockwatch-sources.js';

const mk = (o: { indicator?: string[]; feeds?: string[]; unconfigured?: string[]; off?: string[] }) =>
  createSourceRequirements({
    indicatorSources: [...(o.indicator ?? []), ...(o.feeds ?? [])],
    feedSources: o.feeds ?? [],
    configured: async (s) => !(o.unconfigured ?? []).includes(s),
    feedEnabled: async (s) => !(o.off ?? []).includes(s),
  });

describe('source requirements (fail-closed parity)', () => {
  it('a feed without credentials is neither active nor requirable', async () => {
    const r = mk({ feeds: ['urlhaus:hosts'], unconfigured: ['urlhaus:hosts'] });
    expect(await r.active()).toEqual([]);
    expect(await r.anyRequirable()).toBe(false); // gate behaves as off, like the old "feed skipped"
  });

  it('becomes active and requirable once the credential resolves', async () => {
    const r = mk({ feeds: ['urlhaus:hosts'] });
    expect(await r.active()).toEqual(['urlhaus:hosts']);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('a configured feed switched off is inactive but still requirable (stays fail-closed)', async () => {
    const r = mk({ feeds: ['certpl:domains'], off: ['certpl:domains'] });
    expect(await r.active()).toEqual([]);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('config-listed (non-feed) sources are always active and requirable', async () => {
    const r = mk({ indicator: ['custom:hosts'], feeds: ['urlhaus:hosts'], unconfigured: ['urlhaus:hosts'] });
    expect(await r.active()).toEqual(['custom:hosts']);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('no sources at all is not requirable', async () => {
    const r = mk({});
    expect(await r.active()).toEqual([]);
    expect(await r.anyRequirable()).toBe(false);
  });
});
