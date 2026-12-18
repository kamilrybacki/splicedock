import { describe, expect, it } from 'vitest';
import { renderToolDetail, type ToolDetailViewInput } from '../../../src/services/admin/adapters/fastify/web/pages/tools/detail/index.js';

type Recent = ToolDetailViewInput['recent'][number];
type Metric = NonNullable<ToolDetailViewInput['metric']>;

const base = (over: Partial<ToolDetailViewInput> = {}): ToolDetailViewInput => ({
  tool: 'kubectl',
  view: { tool: 'kubectl', file_policy: null, override: null, effective: null },
  metric: null,
  recent: [],
  ...over,
});

const metric = (over: Partial<Metric> = {}): Metric => ({
  total: 0, allow: 0, deny: 0, rule_denies: {}, buckets_1h: [], ...over,
});

function unescape(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function attr(html: string, name: string): string {
  const m = new RegExp(`${name}="([^"]*)"`).exec(html);
  if (!m) throw new Error(`attribute ${name} not found`);
  return unescape(m[1] ?? '');
}

/** The status strip text: "source <tag>" */
function sourceLabel(html: string): string {
  const m = /source <span[^>]*>(?:<span[^>]*><\/span>)?([^<]*)<\/span>/.exec(html);
  if (!m) throw new Error('source tag not found');
  return (m[1] ?? '').trim();
}

function chipHref(html: string, label: string): { href: string; cls: string; hasMarker: boolean } {
  const m = new RegExp(`<a href="([^"]*)" class="([^"]*)">${label}( <span[^>]*title="has its own override"[^>]*></span>)?</a>`).exec(html);
  if (!m) throw new Error(`chip ${label} not found`);
  return { href: unescape(m[1] ?? ''), cls: m[2] ?? '', hasMarker: !!m[3] };
}

describe('renderToolDetail', () => {
  describe('header and navigation', () => {
    it('shows the tool name, back link and an encoded audit-log link', () => {
      const html = renderToolDetail(base({ tool: 'my tool/x' }));
      expect(html).toContain('<h1 class="break-all font-mono text-2xl font-bold tracking-tight sm:text-3xl">my tool/x</h1>');
      expect(html).toContain('href="/admin/tools"');
      expect(html).toContain('href="/admin/monitor?tool=my%20tool%2Fx"');
      expect(html).toContain('Audit log');
    });

    it('escapes a hostile tool name everywhere', () => {
      const evil = `"><script>alert(1)</script>`;
      const html = renderToolDetail(base({ tool: evil }));
      expect(html).not.toContain('<script>alert(1)');
      expect(attr(html, 'data-tool')).toBe(evil);
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    it('ends with the client script and hides x-cloak elements', () => {
      const html = renderToolDetail(base());
      expect(html.startsWith('<style>[x-cloak]')).toBe(true);
      expect(html.trimEnd().endsWith('</script>')).toBe(true);
      expect(html).toContain('x-data="policyEditor"');
    });
  });

  describe('source tag (unscoped)', () => {
    it('is none without any policy', () => {
      expect(sourceLabel(renderToolDetail(base()))).toBe('none');
    });
    it('is file when only a file policy exists', () => {
      const v = { tool: 'kubectl', file_policy: { a: 1 }, override: null, effective: { a: 1 } };
      expect(sourceLabel(renderToolDetail(base({ view: v })))).toBe('file');
    });
    it('is override when an override exists, even alongside a file policy', () => {
      const v = { tool: 'kubectl', file_policy: { a: 1 }, override: { b: 2 }, effective: { b: 2 } };
      expect(sourceLabel(renderToolDetail(base({ view: v })))).toBe('override');
    });
  });

  describe('source tag (profile scoped)', () => {
    const scoped = (v: Partial<ToolDetailViewInput['view']>, profileOverride?: unknown): string =>
      sourceLabel(renderToolDetail(base({
        profile: 'ops',
        profile_override: profileOverride,
        view: { tool: 'kubectl', file_policy: null, override: null, effective: null, ...v },
      })));

    it('prefers the profile override', () => {
      expect(scoped({ override: { x: 1 }, file_policy: { y: 1 } }, { z: 1 })).toBe('profile override');
    });
    it('inherits the all-profiles override', () => {
      expect(scoped({ override: { x: 1 }, file_policy: { y: 1 } })).toBe('inherited: all-profiles override');
    });
    it('inherits the file policy', () => {
      expect(scoped({ file_policy: { y: 1 } })).toBe('inherited: file policy');
    });
    it('is none with nothing to inherit', () => {
      expect(scoped({})).toBe('none');
    });
  });

  describe('scope selector', () => {
    it('renders only the all-profiles chip when no profiles are supplied', () => {
      const html = renderToolDetail(base());
      const all = chipHref(html, 'All profiles');
      expect(all.href).toBe('/admin/tools/kubectl');
      expect(all.cls).toContain('border-primary bg-primary/10');
      expect(all.hasMarker).toBe(false);
      expect(html).toContain('href="/admin/config"');
    });

    it('marks the all-profiles chip when an override exists', () => {
      const v = { tool: 'kubectl', file_policy: null, override: { a: 1 }, effective: { a: 1 } };
      expect(chipHref(renderToolDetail(base({ view: v })), 'All profiles').hasMarker).toBe(true);
    });

    it('builds one encoded chip per profile and marks only those with overrides', () => {
      const html = renderToolDetail(base({
        tool: 'a/b',
        profiles: ['ops', 'dev team'],
        view: { tool: 'a/b', file_policy: null, override: null, effective: null, profile_overrides: ['dev team'] },
      }));
      expect(chipHref(html, 'ops')).toMatchObject({ href: '/admin/tools/a%2Fb?profile=ops', hasMarker: false });
      expect(chipHref(html, 'dev team')).toMatchObject({ href: '/admin/tools/a%2Fb?profile=dev%20team', hasMarker: true });
    });

    it('activates the selected profile chip and deactivates all-profiles', () => {
      const html = renderToolDetail(base({ profile: 'ops', profiles: ['ops', 'dev'] }));
      expect(chipHref(html, 'ops').cls).toContain('border-primary bg-primary/10');
      expect(chipHref(html, 'dev').cls).not.toContain('bg-primary/10');
      expect(chipHref(html, 'All profiles').cls).not.toContain('bg-primary/10');
    });

    it('escapes profile labels', () => {
      const html = renderToolDetail(base({ profiles: ['<i>x</i>'] }));
      expect(html).not.toContain('<i>x</i>');
      expect(html).toContain('&lt;i&gt;x&lt;/i&gt;');
    });
  });

  describe('scope hint', () => {
    it('explains the default when unscoped', () => {
      expect(renderToolDetail(base())).toContain('This is the default for every profile');
    });
    it('says the profile has its own policy', () => {
      const html = renderToolDetail(base({ profile: 'ops', profile_override: { a: 1 } }));
      expect(html).toContain('<strong>ops</strong> has its own policy');
    });
    it('says it inherits the all-profiles override', () => {
      const v = { tool: 'kubectl', file_policy: null, override: { a: 1 }, effective: { a: 1 } };
      expect(renderToolDetail(base({ profile: 'ops', view: v }))).toContain('inherits the all-profiles override');
    });
    it('says it inherits the file policy otherwise', () => {
      expect(renderToolDetail(base({ profile: 'ops' }))).toContain('inherits the file policy');
    });
    it('escapes the profile name in the hint', () => {
      const html = renderToolDetail(base({ profile: '<b>p</b>' }));
      expect(html).toContain('<strong>&lt;b&gt;p&lt;/b&gt;</strong>');
    });
  });

  describe('metrics strip', () => {
    const kpiValue = (html: string, label: string): string => {
      const m = new RegExp(`${label}</[^>]+>[\\s\\S]*?>([^<>]+)</`).exec(html);
      return (m?.[1] ?? '').trim();
    };

    it('shows zeros and a dash deny rate with no metric', () => {
      const html = renderToolDetail(base());
      expect(kpiValue(html, 'Total')).toBe('0');
      expect(kpiValue(html, 'Deny rate')).toBe('—');
      expect(html).toContain('24h calls');
    });

    it('shows a dash deny rate when the metric total is zero', () => {
      expect(kpiValue(renderToolDetail(base({ metric: metric() })), 'Deny rate')).toBe('—');
    });

    it('computes the deny rate to one decimal', () => {
      const html = renderToolDetail(base({ metric: metric({ total: 8, allow: 7, deny: 1, buckets_1h: [1, 2, 5] }) }));
      expect(kpiValue(html, 'Total')).toBe('8');
      expect(kpiValue(html, 'Allow')).toBe('7');
      expect(kpiValue(html, 'Deny')).toBe('1');
      expect(kpiValue(html, 'Deny rate')).toBe('12.5%');
    });

    it('tones the deny tile only when there are denies', () => {
      const withDeny = renderToolDetail(base({ metric: metric({ total: 2, deny: 2 }) }));
      const without = renderToolDetail(base({ metric: metric({ total: 2, allow: 2 }) }));
      expect(withDeny).toContain('text-destructive');
      const denyTile = (h: string): string => {
        const m = /Deny<\/[^>]+>[\s\S]*?<\/div>/.exec(h);
        if (!m) throw new Error('deny tile not found');
        return m[0];
      };
      expect(denyTile(withDeny)).toContain('text-destructive');
      expect(denyTile(without)).not.toContain('text-destructive');
    });
  });

  describe('editor bootstrap data', () => {
    it('uses an empty policy and null file baseline when nothing exists', () => {
      const html = renderToolDetail(base());
      expect(JSON.parse(attr(html, 'data-policy'))).toEqual({});
      expect(JSON.parse(attr(html, 'data-file-policy'))).toBeNull();
      expect(attr(html, 'data-profile')).toBe('');
    });

    it('unscoped: prefers the override over effective and baselines on the file policy', () => {
      const v = { tool: 'kubectl', file_policy: { f: 1 }, override: { o: 1 }, effective: { e: 1 } };
      const html = renderToolDetail(base({ view: v }));
      expect(JSON.parse(attr(html, 'data-policy'))).toEqual({ o: 1 });
      expect(JSON.parse(attr(html, 'data-file-policy'))).toEqual({ f: 1 });
    });

    it('unscoped: falls back to the effective policy without an override', () => {
      const v = { tool: 'kubectl', file_policy: { f: 1 }, override: null, effective: { e: 1 } };
      expect(JSON.parse(attr(renderToolDetail(base({ view: v })), 'data-policy'))).toEqual({ e: 1 });
    });

    it('scoped: prefers the profile override and baselines on the inherited effective policy', () => {
      const v = { tool: 'kubectl', file_policy: { f: 1 }, override: null, effective: { e: 1 } };
      const html = renderToolDetail(base({ profile: 'ops', profile_override: { p: 1 }, view: v }));
      expect(JSON.parse(attr(html, 'data-policy'))).toEqual({ p: 1 });
      expect(JSON.parse(attr(html, 'data-file-policy'))).toEqual({ e: 1 });
      expect(attr(html, 'data-profile')).toBe('ops');
    });

    it('scoped: falls back to effective, then to an empty policy', () => {
      const v = { tool: 'kubectl', file_policy: null, override: null, effective: { e: 1 } };
      expect(JSON.parse(attr(renderToolDetail(base({ profile: 'ops', view: v })), 'data-policy'))).toEqual({ e: 1 });
      expect(JSON.parse(attr(renderToolDetail(base({ profile: 'ops' })), 'data-policy'))).toEqual({});
    });

    it('keeps quotes and markup inside policy JSON from breaking the attribute', () => {
      const v = { tool: 'kubectl', file_policy: null, override: { deny_args: ['"><img src=x onerror=1>'] }, effective: null };
      const html = renderToolDetail(base({ view: v }));
      expect(html).not.toContain('<img src=x');
      expect(JSON.parse(attr(html, 'data-policy'))).toEqual({ deny_args: ['"><img src=x onerror=1>'] });
    });
  });

  describe('recent activity', () => {
    const ev = (over: Partial<Recent> = {}): Recent => ({
      ts: Date.parse('2026-01-02T03:04:05Z'), tool: 'kubectl', decision: 'allow', ...over,
    });

    it('shows the empty state', () => {
      const html = renderToolDetail(base());
      expect(html).toContain('Recent activity (0)');
      expect(html).toContain('No activity.');
    });

    it('renders time, argc, decision and rule per row', () => {
      const html = renderToolDetail(base({ recent: [ev({ decision: 'deny', argv_len: 4, rule: 'deny_subcommands' })] }));
      expect(html).toContain('Recent activity (1)');
      expect(html).toContain('>03:04:05<');
      expect(html).toContain('>4<');
      expect(html).toContain('deny_subcommands');
      expect(html).toContain('bg-destructive');
      expect(html).not.toContain('No activity.');
    });

    it('renders blanks for a missing argc and rule', () => {
      const html = renderToolDetail(base({ recent: [ev()] }));
      expect(html).toContain('<td class="px-3 py-2"></td><td class="px-3 py-2"><span');
      expect(html).toMatch(/<td class="px-3 py-2"><\/td><\/tr>/);
    });

    it('shows a dash for a non-finite timestamp', () => {
      expect(renderToolDetail(base({ recent: [ev({ ts: Number.NaN })] }))).toContain('<td class="px-3 py-2 text-faint">—</td>');
    });

    it('renders an approval decision with the warning tone', () => {
      expect(renderToolDetail(base({ recent: [ev({ decision: 'approval' })] }))).toContain('bg-warning');
    });

    it('caps the rendered rows at 50 but reports the full count', () => {
      const recent = Array.from({ length: 60 }, (_, i) => ev({ rule: `r${i}` }));
      const html = renderToolDetail(base({ recent }));
      expect(html).toContain('Recent activity (60)');
      expect(html).toContain('>r49<');
      expect(html).not.toContain('>r50<');
    });

    it('escapes the rule text', () => {
      const html = renderToolDetail(base({ recent: [ev({ rule: '<script>x</script>' })] }));
      expect(html).not.toContain('<script>x</script>');
      expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    });
  });

  describe('description', () => {
    it('shows the config description under the title, escaped', () => {
      const html = renderToolDetail(base({ description: 'Herdr (hc) — terminals <b>x</b>' }));
      expect(html).toContain('data-tool-description');
      expect(html).toContain('Herdr (hc) — terminals &lt;b&gt;x&lt;/b&gt;');
      expect(html).not.toContain('<b>x</b>');
    });

    it('renders nothing when the tool has no description', () => {
      expect(renderToolDetail(base())).not.toContain('data-tool-description');
      expect(renderToolDetail(base({ description: '   ' }))).not.toContain('data-tool-description');
    });
  });
});
