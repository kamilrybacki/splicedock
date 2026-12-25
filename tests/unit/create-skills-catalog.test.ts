// Composition-root supplier behind the admin Skills page: merges the served
// catalog, rejections, review rows and per-profile visibility.

import { describe, expect, it } from 'vitest';
import { createSkillsCatalog } from '../../src/create-skills-catalog.js';
import { SkillRegistryNotReadyError } from '../../src/services/skills/base.js';

const served = (path: string) => ({
  name: path, description: `${path} d`, path, uri: `skill://${path}/SKILL.md`, digest: 'sha256:abc', fileCount: 1, totalBytes: 10,
});

const finding = JSON.stringify([{ ruleId: 'r1', severity: 'high', file: 'SKILL.md', line: 3, excerpt: 'curl x | sh' }]);

function review(over: Record<string, unknown>) {
  return {
    skill_path: 'p', aggregate_digest: 'd', verdict: 'suspicious', findings_json: finding, status: 'pending',
    approval_id: 'apr-1', decided_by: null, decided_at: null, created_at: 1, ...over,
  };
}

function build(over: Record<string, unknown> = {}) {
  const registry = {
    catalog: () => [served('alpha')],
    profilesFor: () => new Map([['alpha', ['workspace']]]),
    rejections: [
      { path: 'pend', reason: 'pending_review', message: 'needs review' },
      { path: 'bad', reason: 'blocked', message: 'blocked by scan' },
      { path: 'inv', reason: 'invalid', message: 'bad frontmatter' },
    ],
    lastRefreshedAt: 1_700_000_000_000,
    ...over,
  };
  const store = {
    listSkillReviews: async () => [
      review({ skill_path: 'pend', approval_id: 'apr-9' }),
      review({ skill_path: 'bad', status: 'rejected', approval_id: 'apr-3' }),
    ],
  };
  const profiles = { getAllProfiles: () => [{ name: 'workspace', skills: ['*'] }] };
  return createSkillsCatalog({
    skills: registry as never, store: store as never, profiles: profiles as never, pod: 'pod-1',
  });
}

describe('createSkillsCatalog', () => {
  it('is disabled and empty when skills are off', async () => {
    const supplier = createSkillsCatalog({ skills: undefined, store: {} as never, profiles: {} as never, pod: 'pod-1' });
    expect(await supplier()).toEqual({ enabled: false, pod: 'pod-1', lastRefreshedAt: null, served: [], rejections: [] });
  });

  it('merges served entries, profiles, pod and lastRefreshedAt', async () => {
    const catalog = await build()();
    expect(catalog.enabled).toBe(true);
    expect(catalog.pod).toBe('pod-1');
    expect(catalog.lastRefreshedAt).toBe(1_700_000_000_000);
    expect(catalog.served).toEqual([{ ...served('alpha'), profiles: ['workspace'] }]);
  });

  it('joins rejections to their review (approval id, findings)', async () => {
    const { rejections } = await build()();
    const pend = rejections.find(r => r.path === 'pend')!;
    expect(pend.reason).toBe('pending_review');
    expect(pend.approvalId).toBe('apr-9');
    expect(pend.findings[0]?.ruleId).toBe('r1');
    const inv = rejections.find(r => r.path === 'inv')!;
    expect(inv.approvalId).toBeNull();
    expect(inv.findings).toEqual([]);
  });

  it('prefers the pending review when a path has several rows', async () => {
    const registry = { catalog: () => [], profilesFor: () => new Map(), rejections: [{ path: 'pend', reason: 'pending_review', message: 'm' }], lastRefreshedAt: undefined };
    const store = { listSkillReviews: async () => [review({ skill_path: 'pend', status: 'rejected', approval_id: 'old' }), review({ skill_path: 'pend', approval_id: 'new' })] };
    const supplier = createSkillsCatalog({ skills: registry as never, store: store as never, profiles: { getAllProfiles: () => [] } as never, pod: 'x' });
    const { rejections, lastRefreshedAt } = await supplier();
    expect(rejections[0]?.approvalId).toBe('new');
    expect(lastRefreshedAt).toBeNull();
  });

  it('still answers when the review store fails', async () => {
    const registry = { catalog: () => [], profilesFor: () => new Map(), rejections: [{ path: 'pend', reason: 'pending_review', message: 'm' }], lastRefreshedAt: 1 };
    const store = { listSkillReviews: async () => { throw new Error('db down'); } };
    const supplier = createSkillsCatalog({ skills: registry as never, store: store as never, profiles: { getAllProfiles: () => [] } as never, pod: 'x' });
    const { rejections } = await supplier();
    expect(rejections[0]?.approvalId).toBeNull();
  });

  it('degrades to an empty catalog before the first load', async () => {
    const catalog = await build({ catalog: () => { throw new SkillRegistryNotReadyError(); } })();
    expect(catalog.enabled).toBe(true);
    expect(catalog.served).toEqual([]);
  });

  const supplierFor = (rejections: unknown[], rows: unknown[]) => createSkillsCatalog({
    skills: { catalog: () => [], profilesFor: () => new Map(), rejections, lastRefreshedAt: 1 } as never,
    store: { listSkillReviews: async () => rows } as never,
    profiles: { getAllProfiles: () => [] } as never,
    pod: 'x',
  });
  const other = JSON.stringify([{ ruleId: 'r2', severity: 'high', file: 'SKILL.md', line: 1, excerpt: 'e' }]);

  it('a blocked rejection shows the newest row (newer rejected D2 beats old pending D1)', async () => {
    // listSkillReviews is created_at DESC: D2 first.
    const rows = [
      review({ skill_path: 'p', aggregate_digest: 'D2', status: 'rejected', findings_json: other, approval_id: 'apr-d2', created_at: 20 }),
      review({ skill_path: 'p', aggregate_digest: 'D1', status: 'pending', approval_id: 'apr-d1', created_at: 10 }),
    ];
    const { rejections } = await supplierFor([{ path: 'p', reason: 'blocked', message: 'm' }], rows)();
    expect(rejections[0]?.approvalId).toBe('apr-d2');
    expect(rejections[0]?.findings[0]?.ruleId).toBe('r2');
  });

  it('shows the review of the content that was held, not of a newer version', async () => {
    const rows = [
      review({ skill_path: 'p', aggregate_digest: 'D2', status: 'pending', findings_json: other, approval_id: 'apr-d2', created_at: 20 }),
      review({ skill_path: 'p', aggregate_digest: 'D1', status: 'pending', approval_id: 'apr-d1', created_at: 10 }),
    ];
    const held = { path: 'p', reason: 'pending_review', message: 'm' };
    const { rejections } = await supplierFor([{ ...held, digest: 'D1' }, { ...held, digest: 'unseen' }], rows)();
    expect(rejections.map((r) => r.approvalId)).toEqual(['apr-d1', null]);
    expect(rejections[1]?.findings).toEqual([]);
  });

  it('a pending_review rejection shows the newest pending row, not a newer decided one', async () => {
    const rows = [
      review({ skill_path: 'p', aggregate_digest: 'D3', status: 'rejected', findings_json: other, approval_id: 'apr-d3', created_at: 30 }),
      review({ skill_path: 'p', aggregate_digest: 'D2', status: 'pending', approval_id: 'apr-d2', created_at: 20 }),
      review({ skill_path: 'p', aggregate_digest: 'D1', status: 'pending', approval_id: 'apr-d1', created_at: 10 }),
    ];
    const { rejections } = await supplierFor([{ path: 'p', reason: 'pending_review', message: 'm' }], rows)();
    expect(rejections[0]?.approvalId).toBe('apr-d2');
    expect(rejections[0]?.findings[0]?.ruleId).toBe('r1');
  });

  it.each(['invalid-frontmatter', 'oversized', 'duplicate-uri', 'too-many-files'])(
    'a structural rejection (%s) never carries a stale review',
    async (reason) => {
      const { rejections } = await supplierFor([{ path: 'p', reason, message: 'm' }], [review({ skill_path: 'p', approval_id: 'stale' })])();
      expect(rejections[0]?.findings).toEqual([]);
      expect(rejections[0]?.approvalId).toBeNull();
    },
  );

  it('orders rejections by path', async () => {
    const list = ['zeta', 'alpha', 'mid'].map(path => ({ path, reason: 'oversized', message: 'm' }));
    const { rejections } = await supplierFor(list, [])();
    expect(rejections.map(r => r.path)).toEqual(['alpha', 'mid', 'zeta']);
  });
});
