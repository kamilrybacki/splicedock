// Composition-root supplier for skill__learn (ADR 0015 slice 2): decides
// whether a learner is wired at all and gives it the learn root only.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSkillsLearn } from '../../src/create-skills-learn.js';
import { MemoryReviewStore } from './skills/helpers/memory-review-store.js';

const port = () => ({
  refresh: async () => undefined,
  catalog: () => [] as { path: string; digest: string }[],
  rejections: [] as never[],
});

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-learn-supplier-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function config(over: Record<string, unknown> = {}, scan = true) {
  return { enabled: true, dirs: [root], scan: { enabled: scan }, learn: { dir: root }, ...over } as never;
}

describe('createSkillsLearn', () => {
  it('is undefined when skills are disabled', () => {
    expect(createSkillsLearn({ skills: config({ enabled: false }), registry: port(), reviews: new MemoryReviewStore(), audit: vi.fn() })).toBeUndefined();
  });

  it('is undefined without a learn dir', () => {
    expect(createSkillsLearn({ skills: config({ learn: {} }), registry: port(), reviews: new MemoryReviewStore(), audit: vi.fn() })).toBeUndefined();
  });

  it('is undefined when the scanner is off, since nothing could hold a draft', () => {
    expect(createSkillsLearn({ skills: config({}, false), registry: port(), reviews: new MemoryReviewStore(), audit: vi.fn() })).toBeUndefined();
  });

  it('is undefined without a registry or a review store', () => {
    expect(createSkillsLearn({ skills: config(), registry: undefined, reviews: new MemoryReviewStore(), audit: vi.fn() })).toBeUndefined();
    expect(createSkillsLearn({ skills: config(), registry: port(), reviews: undefined, audit: vi.fn() })).toBeUndefined();
  });

  it('writes a draft into the learn dir and ignores dot-directories when counting drafts', async () => {
    const audit = vi.fn();
    const learner = createSkillsLearn({ skills: config(), registry: port(), reviews: new MemoryReviewStore(), audit });
    expect(learner).toBeDefined();
    const result = await learner!.learn(
      { profile: 'p', tokenId: 't' },
      { name: 'note', description: 'A note', body: '# Steps\nDo it.\n', files: [] },
    );
    expect(result.ok).toBe(true);
    expect((await fs.readFile(path.join(root, 'note', 'SKILL.md'), 'utf8')).length).toBeGreaterThan(0);
    // The writer leaves .staging behind; a second skill must not count it as a draft.
    const again = await learner!.learn(
      { profile: 'p', tokenId: 't' },
      { name: 'other', description: 'Another', body: '# More\nText.\n', files: [] },
    );
    expect(again.ok).toBe(true);
    expect(audit).toHaveBeenCalledTimes(2);
  });
});
