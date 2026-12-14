import { describe, expect, it } from 'vitest';
import { createSourceRequirements } from '../../../src/dockwatch-sources.js';

const mk = (o: { indicator?: string[]; feeds?: string[]; unconfigured?: string[]; off?: string[]; throws?: boolean }) =>
  createSourceRequirements({
    explicitSources: o.indicator ?? [],
    feedSources: o.feeds ?? [],
    configured: async (s) => {
      if (o.throws) throw new Error('settings read failed');
      return !(o.unconfigured ?? []).includes(s);
    },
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

  it('an explicitly listed feed source stays required with no key (fail closed, not disabled)', async () => {
    const r = mk({ indicator: ['urlhaus:hosts'], feeds: ['urlhaus:hosts'], unconfigured: ['urlhaus:hosts'] });
    expect(await r.active()).toEqual(['urlhaus:hosts']);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('an explicit feed source still honours its runtime switch being off', async () => {
    const r = mk({ indicator: ['urlhaus:hosts'], feeds: ['urlhaus:hosts'], unconfigured: ['urlhaus:hosts'], off: ['urlhaus:hosts'] });
    expect(await r.active()).toEqual([]);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('a failing configured() check keeps an implicit feed required (fail closed)', async () => {
    const r = mk({ feeds: ['urlhaus:hosts'], throws: true });
    expect(await r.active()).toEqual(['urlhaus:hosts']);
    expect(await r.anyRequirable()).toBe(true);
  });

  it('explicit and implicit sources are deduplicated and keep order', async () => {
    const r = mk({ indicator: ['custom:hosts', 'urlhaus:hosts'], feeds: ['urlhaus:hosts', 'certpl:domains'] });
    expect(await r.active()).toEqual(['custom:hosts', 'urlhaus:hosts', 'certpl:domains']);
  });
});
