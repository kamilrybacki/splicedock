import { describe, expect, it } from 'vitest';
import { renderOverviewPage } from '../../../src/services/admin/adapters/fastify/web/pages/overview.js';
import { renderSkillsPage } from '../../../src/services/admin/adapters/fastify/web/pages/skills.js';
import type { SkillsCatalog, SkillUsageView } from '../../../src/services/admin/adapters/fastify/web/types.js';

const LAST = Date.UTC(2026, 11, 12, 9, 15, 0);

function usage(entries: Record<string, SkillUsageView>): ReadonlyMap<string, SkillUsageView> {
  return new Map(Object.entries(entries));
}

const base = { toolNames: [], metrics: [], recent: [], recentDenies: [], pending: null };

describe('overview skills panel', () => {
  it('says skills are not enabled when there is no skills block', () => {
    const html = renderOverviewPage(base);
    expect(html).toMatch(/skills not enabled/i);
  });

  it('shows served count, total reads and the top skills by reads', () => {
    const html = renderOverviewPage({
      ...base,
      skills: {
        served: 7,
        usage: usage({
          'acme/refunds': { reads24h: 30, lastRead: LAST },
          'acme/billing': { reads24h: 12, lastRead: LAST },
          idle: { reads24h: 0, lastRead: LAST },
        }),
      },
    });
    expect(html).toContain('Skill reads');
    expect(html).toContain('42');
    expect(html).toContain('7 served');
    expect(html.indexOf('acme/refunds')).toBeGreaterThan(-1);
    expect(html.indexOf('acme/refunds')).toBeLessThan(html.indexOf('acme/billing'));
    expect(html).not.toContain('>idle<');
  });

  it('limits the top list to five skills', () => {
    const entries: Record<string, SkillUsageView> = {};
    for (let i = 1; i <= 8; i += 1) entries[`s${i}`] = { reads24h: 100 - i, lastRead: LAST };
    const html = renderOverviewPage({ ...base, skills: { served: 8, usage: usage(entries) } });
    expect(html).toContain('s5');
    expect(html).not.toContain('>s6<');
  });

  it('says usage is unavailable when the usage lookup failed', () => {
    const html = renderOverviewPage({ ...base, skills: { served: 3, usage: undefined } });
    expect(html).toMatch(/usage unavailable/i);
    expect(html).toContain('3 served');
  });

  it('renders an empty state when nothing was read', () => {
    const html = renderOverviewPage({ ...base, skills: { served: 2, usage: usage({}) } });
    expect(html).toMatch(/no skill reads/i);
  });

  it('escapes skill names', () => {
    const html = renderOverviewPage({
      ...base,
      skills: { served: 1, usage: usage({ '<img src=x>': { reads24h: 1, lastRead: LAST } }) },
    });
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain('&lt;img src=x&gt;');
  });
});

function catalog(): SkillsCatalog {
  const served = (name: string): SkillsCatalog['served'][number] => ({
    name,
    description: `${name} skill`,
    path: `acme/${name}`,
    uri: `skill://acme/${name}/SKILL.md`,
    digest: `sha256:${'ab'.repeat(32)}`,
    fileCount: 1,
    totalBytes: 10,
    profiles: ['workspace'],
  });
  return { enabled: true, pod: 'p-0', lastRefreshedAt: LAST, served: [served('refunds'), served('quiet')], rejections: [], count: 2 };
}

describe('skills page usage columns', () => {
  it('shows reads and last read per skill, joined by path', () => {
    const html = renderSkillsPage({
      catalog: catalog(),
      usage: usage({ 'acme/refunds': { reads24h: 9, lastRead: LAST } }),
    });
    expect(html).toContain('9 reads · 24h');
    expect(html).toContain('2026-12-12 09:15:00 UTC');
  });

  it('shows zero reads and never for unused skills', () => {
    const html = renderSkillsPage({ catalog: catalog(), usage: usage({}) });
    expect(html).toContain('0 reads · 24h');
    expect(html).toMatch(/last read never/i);
  });

  it('omits the usage figures when no usage is supplied', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).not.toMatch(/reads · 24h/);
  });

  it('uses the singular for one read', () => {
    const html = renderSkillsPage({ catalog: catalog(), usage: usage({ 'acme/refunds': { reads24h: 1, lastRead: LAST } }) });
    expect(html).toContain('1 read · 24h');
  });
});
