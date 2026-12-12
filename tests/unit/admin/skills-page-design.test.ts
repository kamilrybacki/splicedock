import { describe, expect, it } from 'vitest';
import { renderSkillsPage } from '../../../src/services/admin/adapters/fastify/web/pages/skills.js';
import type { SkillsCatalog, SkillsCatalogServed } from '../../../src/services/admin/adapters/fastify/web/types.js';

const LIMITS = { maxFiles: 512, maxTotalBytes: 16 * 1024 * 1024 };
const XSS = '<img src=x onerror=alert(1)>';

function served(name: string, over: Partial<SkillsCatalogServed> = {}): SkillsCatalogServed {
  return {
    name,
    description: `${name} description`,
    path: name,
    uri: `skill://${name}/SKILL.md`,
    digest: `sha256:${'cd'.repeat(32)}`,
    fileCount: 2,
    totalBytes: 1536,
    profiles: ['default'],
    ...over,
  };
}

function catalog(over: Partial<SkillsCatalog> = {}): SkillsCatalog {
  return {
    enabled: true,
    pod: 'splicedock-abc',
    lastRefreshedAt: Date.UTC(2026, 11, 11, 15, 32, 20),
    served: [served('alpha'), served('beta', { profiles: ['default', 'ops'], totalBytes: 1024 * 1024 })],
    rejections: [
      { path: 'gamma', reason: 'pending_review', message: 'held', approvalId: 'ap-1', findings: [{ ruleId: 'prompt-injection', severity: 'high', file: 'SKILL.md', line: 2, excerpt: 'x' }] },
      { path: 'delta', reason: 'blocked', message: 'nope', approvalId: null, findings: [] },
    ],
    ...over,
  };
}

describe('skills page — Lovable layout', () => {
  it('renders a KPI row: served with total size, pending, blocked and the last scan time', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toMatch(/Served<\/div>\s*<div[^>]*>2</);
    expect(html).toContain('1.0 MiB');
    expect(html).toMatch(/Pending review<\/div>\s*<div[^>]*>1</);
    expect(html).toMatch(/Blocked \/ invalid<\/div>\s*<div[^>]*>1</);
    expect(html).toMatch(/Last scan<\/div>\s*<div[^>]*>2026-12-11 15:32:20 UTC</);
    expect(html).not.toMatch(/>Pod<\/div>/);
    expect(html).toContain('pod splicedock-abc');
  });

  it('puts the this-pod-only notice behind a warning left border', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toMatch(/border-l-2 border-warning[^>]*>[^<]*This catalog describes this pod only/);
  });

  it('lays out the lists beside a sticky upload sidebar when upload is enabled', () => {
    const html = renderSkillsPage({ catalog: catalog(), upload: LIMITS });
    expect(html).toContain('lg:grid-cols-[minmax(0,1fr)_340px]');
    expect(html).toContain('lg:sticky');
    expect(html.indexOf('Served skills')).toBeLessThan(html.indexOf('Upload skill'));
  });

  it('uses a single column when upload is disabled', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).not.toContain('340px');
    expect(html).not.toContain('Upload skill');
  });

  it('renders each served skill as an expandable row with chevron, short digest, URI, size and profiles', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
    expect(html).toContain('group-open:rotate-180');
    expect(html).toContain('sha256:cdcdcdcdcdcd');
    expect(html).not.toContain('cd'.repeat(32));
    expect(html).toContain('skill://alpha/SKILL.md');
    expect(html).toContain('2 files · 1.5 KiB');
    expect(html).toContain('profiles: default, ops');
    expect(html).toMatch(/Served<\/span>|>served</i);
  });

  it('expanded panel shows profiles read-only, a copy-URI button and the path', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('Available to profiles');
    expect(html).toContain('data-copy-uri="skill://alpha/SKILL.md"');
    expect(html).not.toMatch(/type="checkbox"[^>]*data-skill/);
  });

  it('adds a search box and a profile filter listing every profile once', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('id="skills-search"');
    expect(html).toContain('placeholder="Search name or description"');
    expect(html).toContain('id="skills-profile-filter"');
    expect(html).toContain('<option value="all">All profiles</option>');
    expect(html.match(/<option value="default">/g)).toHaveLength(1);
    expect(html).toContain('<option value="ops">ops</option>');
    expect(html).toContain('data-skill-name="alpha"');
    expect(html).toContain('id="skills-no-match"');
  });

  it('filter script only toggles hidden and never parses HTML', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    const script = html.slice(html.indexOf('skills-search', html.indexOf('<script>')));
    expect(script).toContain('hidden');
    expect(script).not.toContain('innerHTML');
  });

  it('pending items get an amber card with findings tags and an approval link', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('border-warning/50');
    expect(html).toContain('prompt-injection');
    expect(html).toContain('href="/admin/approvals/ap-1"');
    expect(html).toMatch(/Review & decide|Open approval/i);
  });

  it('blocked items get a red card', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('border-destructive/40');
    expect(html).toContain('delta');
  });

  it('hides the pending panel when nothing is pending', () => {
    const html = renderSkillsPage({ catalog: catalog({ rejections: [] }) });
    expect(html).not.toContain('Pending review ·');
    expect(html).toContain('No skills were blocked or rejected.');
  });

  it('shows the pending count in the panel title', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('Pending review · 1');
    expect(html).toContain('Served skills · 2');
    expect(html).toContain('Blocked / invalid · 1');
  });

  it('upload panel uses a dashed folder picker keeping the script ids', () => {
    const html = renderSkillsPage({ catalog: catalog(), upload: LIMITS });
    expect(html).toContain('border-dashed');
    expect(html).toContain('Choose folder');
    expect(html).toContain('for="skills-upload-files"');
    expect(html).toContain('id="skills-upload-files"');
    expect(html).toContain('id="skills-upload-selected"');
    expect(html).toContain('id="skills-upload-replace"');
    expect(html).toContain('id="skills-upload-submit"');
    expect(html).toContain('512 files, 16.0 MiB');
  });

  it('escapes hostile values in every new surface', () => {
    const html = renderSkillsPage({
      catalog: catalog({
        pod: XSS,
        served: [served(XSS, { description: XSS, uri: XSS, profiles: [XSS] })],
      }),
    });
    expect(html).not.toContain(XSS);
  });

  it('escapes quotes and angle brackets in profile names used inside attributes', () => {
    const hostile = '"><svg onload=alert(1)>';
    const html = renderSkillsPage({
      catalog: catalog({ served: [served('alpha', { profiles: [hostile] })] }),
    });
    expect(html).not.toContain(hostile);
    expect(html).not.toContain('<svg onload');
  });

  it('emits inline scripts that parse as valid JavaScript', () => {
    const html = renderSkillsPage({ catalog: catalog(), upload: { maxFiles: 512, maxTotalBytes: 16 * 1024 * 1024 } });
    const bodies = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
    expect(bodies.length).toBeGreaterThanOrEqual(3);
    for (const body of bodies) {
      expect(() => new Function(body)).not.toThrow();
    }
  });

  it('keeps the rescan status out of the page head so a long message cannot squeeze the description', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    // The status paragraph comes after the closing of the head grid, never inside it.
    expect(html).toMatch(/id="skills-rescan"[\s\S]*?<\/button>\s*<\/div>\s*<p id="skills-rescan-status"/);
    expect(html).toMatch(/<p id="skills-rescan-status"[^>]*role="status"[^>]*class="[^"]*break-words/);
  });

  it('tells a session redirect and an HTTP status apart from a plain failure', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain("redirect: 'manual'");
    expect(html).toContain("response.type === 'opaqueredirect'");
    expect(html).toContain('Session expired');
    expect(html).toContain('response.status');
  });
});
