import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { renderAutomaticApprovals } from '../../../src/services/admin/adapters/fastify/web/pages/approvals/automatic.js';
import { GRANT_TTL, GRANT_USE_MAX } from '../../../src/services/approvals/grants/standing.js';

const DAY = 86_400_000;
const NOW = Date.now();
const live = {
  id: 'g', tool: 'kubectl', verb_path: 'delete', resource_kind: 'job', namespace: 'batch', profile: 'ops',
  created_at: NOW - 1000, expires_at: NOW + GRANT_TTL, use_count: 1, use_count_max: GRANT_USE_MAX,
  last_used_at: null as number | null, revoked_at: null as number | null, suspended_at: null as number | null,
};

/** Just enough DOM for the page's script: it only creates elements and sets textContent. */
class FakeElement {
  textContent = ''; className = ''; children: FakeElement[] = [];
  append(...nodes: FakeElement[]): void { this.children.push(...nodes); }
}

/** Runs the script the page ships against one answer of GET /api/v1/grants. */
async function openPage(view: { enabled: boolean; data: ReadonlyArray<typeof live> }) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(renderAutomaticApprovals())?.[1];
  if (script === undefined) throw new Error('the automatic approvals page has no script');
  const byId = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => { const found = byId.get(id) ?? new FakeElement(); byId.set(id, found); return found; };
  runInNewContext(script, {
    document: { getElementById: element, createElement: () => new FakeElement() },
    fetch: async () => ({ json: async () => ({ ...view, exceptions: [] }) }),
    location: {}, FormData: class {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { note: element('state-note').textContent, rows: element('grants').children.map((row) => row.children.map((cell) => cell.textContent)) };
}

describe('automatic approvals page', () => {
  it('states the limits the gateway enforces', async () => {
    const { note } = await openPage({ enabled: true, data: [] });
    expect(GRANT_TTL).toBe(3 * DAY);
    expect(note).toContain('three days');
    expect(note).toContain(`${GRANT_USE_MAX} uses`);
  });

  it.each([
    ['active', {}],
    ['active', { use_count: GRANT_USE_MAX - 1 }],
    ['used up', { use_count: GRANT_USE_MAX, last_used_at: NOW - 1000 }],
    ['expired', { expires_at: NOW - 1000 }],
    ['expired', { use_count: GRANT_USE_MAX, expires_at: NOW - 1000 }],
    ['suspended', { suspended_at: NOW - 1000 }],
    ['revoked', { use_count: GRANT_USE_MAX, revoked_at: NOW - 1000 }],
  ])('shows a grant as %s for %j', async (status, over) => {
    const { rows } = await openPage({ enabled: true, data: [{ ...live, ...over }] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(status);
  });
});
