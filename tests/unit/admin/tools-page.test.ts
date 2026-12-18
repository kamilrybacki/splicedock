import { describe, expect, it } from 'vitest';
import { renderToolsPage, type ToolsViewInput } from '../../../src/services/admin/adapters/fastify/web/pages/tools.js';
import type { ToolProposalView } from '../../../src/services/tools/adapters/proposals.js';

type Row = ToolsViewInput['policies'][number];

const row = (tool: string, extra: Partial<Row> = {}): Row => ({
  tool, file_policy: null, override: null, effective: null, ...extra,
});

/** Table rows keyed by tool, each as the visible text of its cells. */
function tableRows(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of html.matchAll(/<tr data-tool="([^"]*)"[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...(m[2] ?? '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => (c[1] ?? '').replace(/<[^>]+>/g, '').trim());
    out.set(m[1] ?? '', cells);
  }
  return out;
}
const cellsOf = (html: string, tool: string): string[] => {
  const cells = tableRows(html).get(tool);
  if (!cells) throw new Error(`no row for ${tool}`);
  return cells;
};
const render = (view: Partial<ToolsViewInput> = {}): string =>
  renderToolsPage({ policies: [], recent_denies: [], metrics: [], ...view });

describe('renderToolsPage', () => {
  describe('empty and counts', () => {
    it('shows the empty state with a call to add the first tool', () => {
      const html = render();
      expect(html).toContain('No tools yet.');
      expect(html).toContain('href="/admin/tools/new"');
      expect(html).toContain('0 tools');
      expect(html).not.toContain('<table');
      expect(html).not.toContain('type="search"');
    });

    it('uses the singular for exactly one tool', () => {
      const html = render({ policies: [row('solo')] });
      expect(html).toContain('>1 tool<');
      expect(html).not.toContain('1 tools');
      expect(html).toContain('<table');
      expect(html).toContain('type="search"');
      expect(html).not.toContain('No tools yet.');
    });

    it('uses the plural for several tools', () => {
      expect(render({ policies: [row('a'), row('b')] })).toContain('>2 tools<');
    });

    it('always renders the page head, add-tool link and authoring banner', () => {
      const html = render();
      expect(html).toContain('Register, inspect and govern the tools your agents can reach.');
      expect(html).toContain('data-tool-authoring-banner');
    });
  });

  describe('ordering and escaping', () => {
    it('sorts tools alphabetically without mutating the input', () => {
      const policies = [row('zeta'), row('alpha'), row('mid')];
      const html = render({ policies });
      expect([...tableRows(html).keys()]).toEqual(['alpha', 'mid', 'zeta']);
      expect(policies.map(p => p.tool)).toEqual(['zeta', 'alpha', 'mid']);
    });

    it('escapes tool names in attributes, text and the encoded link', () => {
      const evil = `x"><script>alert(1)</script>&'`;
      const html = render({ policies: [row(evil)] });
      expect(html).not.toContain('<script>alert(1)');
      expect(html).toContain('data-tool="x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;"');
      expect(html).toContain('href="/admin/tools/x%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E%26&#39;"');
    });

    it('escapes the driver and source labels', () => {
      const html = render({ policies: [row('t', { driver: '<b>d</b>', source: '<i>s</i>' })] });
      expect(html).toContain('&lt;b&gt;d&lt;/b&gt;');
      expect(html).toContain('&lt;i&gt;s&lt;/i&gt;');
      expect(html).not.toContain('<b>d</b>');
    });

    it('wires the client-side filter to the data-tool and data-desc attributes only', () => {
      const html = render({ policies: [row('t', { description: 'needle' })] });
      expect(html).toContain('x-data="{ q: \'\' }"');
      expect(html).toContain("($el.dataset.tool + ' ' + ($el.dataset.desc || '')).toLowerCase().includes(q.toLowerCase())");
      expect(html.match(/x-show="[^"]*"/)?.[0]).not.toContain('needle');
    });
  });

  describe('driver and source columns', () => {
    it('falls back to cli_passthrough and file when omitted', () => {
      expect(cellsOf(render({ policies: [row('t')] }), 't')[1]).toBe('cli_passthrough');
      expect(cellsOf(render({ policies: [row('t')] }), 't')[5]).toBe('file');
    });

    it('shows the supplied driver and source', () => {
      const cells = cellsOf(render({ policies: [row('t', { driver: 'http', source: 'runtime' })] }), 't');
      expect(cells[1]).toBe('http');
      expect(cells[5]).toBe('runtime');
    });

    it('reports override as the source whenever an override exists, whatever the tool source', () => {
      const cells = cellsOf(render({ policies: [row('t', { source: 'runtime', override: { deny_subcommands: ['x'] } })] }), 't');
      expect(cells[5]).toBe('override');
    });
  });

  describe('policy column', () => {
    const mode = (effective: unknown): string => cellsOf(render({ policies: [row('t', { effective })] }), 't')[2] ?? '';

    it.each([
      ['no effective policy', null, '—'],
      ['an undefined effective policy', undefined, '—'],
      ['a non-object effective policy', 'strict', '—'],
      ['an empty policy', {}, 'open'],
      ['only non-list fields', { max_args: 5 }, 'open'],
      ['empty lists', { allow_subcommands: [], deny_subcommands: [] }, 'open'],
      ['non-array rule values', { allow_subcommands: 'ls', deny_subcommands: 'rm' }, 'open'],
      ['allow_subcommands', { allow_subcommands: ['get'] }, 'allowlist'],
      ['allow_subcommand_paths', { allow_subcommand_paths: [['a', 'b']] }, 'allowlist'],
      ['deny_subcommands', { deny_subcommands: ['rm'] }, 'denylist'],
      ['deny_subcommand_paths', { deny_subcommand_paths: [['a', 'b']] }, 'denylist'],
      ['both allow and deny, where allow wins', { allow_subcommands: ['a'], deny_subcommands: ['b'] }, 'allowlist'],
    ])('derives the mode from %s', (_label, effective, expected) => {
      expect(mode(effective)).toBe(expected);
    });

    it('tones allowlist as allow, denylist as deny and the rest as default', () => {
      const html = render({
        policies: [
          row('a', { effective: { allow_subcommands: ['x'] } }),
          row('b', { effective: { deny_subcommands: ['x'] } }),
          row('c', { effective: {} }),
        ],
      });
      const tagFor = (tool: string, label: string): string => {
        const m = new RegExp(`data-tool="${tool}"[\\s\\S]*?(<span class="inline-flex items-center gap-1.5 rounded-full[^"]*">[\\s\\S]*?${label}</span>)`).exec(html);
        if (!m?.[1]) throw new Error(`no tag for ${tool}`);
        return m[1];
      };
      expect(tagFor('a', 'allowlist')).toContain('text-success');
      expect(tagFor('b', 'denylist')).toContain('text-destructive');
      expect(tagFor('c', 'open')).not.toContain('text-success');
      expect(tagFor('c', 'open')).not.toContain('text-destructive');
    });
  });

  describe('metrics columns', () => {
    const metric = (extra: Partial<ToolsViewInput['metrics'][number]> = {}): ToolsViewInput['metrics'][number] =>
      ({ tool: 't', total: 0, allow: 0, deny: 0, ...extra });
    const cells = (m?: ToolsViewInput['metrics'][number]): string[] =>
      cellsOf(render({ policies: [row('t')], metrics: m ? [m] : [] }), 't');

    it('shows dashes when the tool has no metrics at all', () => {
      expect(cells()[3]).toBe('—');
      expect(cells()[4]).toBe('—');
    });

    it('shows dashes for a metric with no buckets and no decisions', () => {
      expect(cells(metric())[3]).toBe('—');
      expect(cells(metric())[4]).toBe('—');
      expect(cells(metric({ buckets_24h: [] }))[3]).toBe('—');
    });

    it('sums the hourly buckets and groups thousands', () => {
      expect(cells(metric({ buckets_24h: [1, 2, 3] }))[3]).toBe('6');
      expect(cells(metric({ buckets_24h: [1200, 34] }))[3]).toBe('1,234');
      expect(cells(metric({ buckets_24h: [0, 0] }))[3]).toBe('0');
    });

    it('computes the deny rate to one decimal over decided calls only', () => {
      expect(cells(metric({ allow: 3, deny: 1 }))[4]).toBe('25.0%');
      expect(cells(metric({ allow: 0, deny: 4 }))[4]).toBe('100.0%');
      expect(cells(metric({ allow: 5, deny: 0 }))[4]).toBe('0.0%');
      expect(cells(metric({ allow: 2, deny: 1 }))[4]).toBe('33.3%');
    });

    it('matches metrics to tools by name and ignores metrics for unknown tools', () => {
      const html = render({
        policies: [row('a'), row('b')],
        metrics: [{ tool: 'b', total: 4, allow: 3, deny: 1, buckets_24h: [4] }, { tool: 'ghost', total: 9, allow: 0, deny: 9, buckets_24h: [9] }],
      });
      expect(cellsOf(html, 'a').slice(3, 5)).toEqual(['—', '—']);
      expect(cellsOf(html, 'b').slice(3, 5)).toEqual(['4', '25.0%']);
      expect(tableRows(html).has('ghost')).toBe(false);
    });
  });

  describe('proposals panel', () => {
    const proposal = (over: Partial<ToolProposalView> = {}): ToolProposalView => ({
      id: 'prop-1',
      toolId: 'myapi__get_user',
      driver: 'http',
      status: 'pending',
      config: {
        type: 'http', name: 'get_user', namespace: 'myapi', description: 'Get a user',
        method: 'GET', url: 'https://api.example.com/users', params: [], auth: { type: 'none' },
      },
      authRequirement: null,
      rationale: 'needed for onboarding',
      findings: [],
      matchingProfiles: [],
      proposedBy: 'agent',
      createdAt: 1000,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      ...over,
    });

    it('omits the proposals panel when there are none', () => {
      expect(render()).not.toContain('Proposed tools awaiting review');
      expect(render({ proposals: [] })).not.toContain('Proposed tools awaiting review');
      expect(render({ proposals: [proposal()] })).toContain('Proposed tools awaiting review');
    });

    it('lists pending proposals with an escaped id', () => {
      const html = render({ proposals: [proposal()] });
      expect(html).toContain('myapi__get_user');
      expect(html).toContain('https://api.example.com/users');
    });

    it('shows the review link for proposals that need credentials', () => {
      const html = render({ proposals: [proposal({ authRequirement: { type: 'bearer', hint: 'api token' } })] });
      expect(html).toContain('Review &amp; fill secrets');
    });

    it('escapes proposal text coming from an agent', () => {
      const html = render({ proposals: [proposal({ rationale: '<img src=x onerror=alert(1)>' })] });
      expect(html).not.toContain('<img src=x');
    });
  });
  describe('descriptions', () => {
    it('shows the config description under the tool name', () => {
      const html = render({ policies: [row('vault', { description: 'Vault secrets lookup' })] });
      expect(cellsOf(html, 'vault')[0]).toContain('Vault secrets lookup');
    });

    it('escapes the description in text, tooltip and search attribute', () => {
      const html = render({ policies: [row('x', { description: '<img src=x onerror=1>"' })] });
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;img src=x onerror=1&gt;');
    });

    it('shows only the first line, truncated, with the full text in the tooltip', () => {
      const long = `${'a'.repeat(300)}\nsecond line`;
      const html = render({ policies: [row('x', { description: long })] });
      const cell = cellsOf(html, 'x')[0] ?? '';
      expect(cell).not.toContain('second line');
      expect(cell).toContain('…');
      expect(html).toContain(`title="${'a'.repeat(300)}`);
    });

    it('prompts to add a description when the tool has none', () => {
      const html = render({ policies: [row('bare')] });
      expect(cellsOf(html, 'bare')[0]).toContain('No description');
    });

    it('makes the description searchable', () => {
      const html = render({ policies: [row('vault', { description: 'Secrets' })] });
      expect(html).toContain('data-desc="Secrets"');
      expect(html).toContain('$el.dataset.desc');
    });
  });
});
