// ADR 0015 slice 1: the composition root must hand skills.import.dir and
// skills.learn.dir to the filesystem source, or every skill is tagged
// 'operator' and an agent-authored skill would be served unreviewed. This goes
// through the real config -> buildSkillRegistry path, with no review store wired
// (the fail-closed path), so it needs no sqlite.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSkillRegistry } from '../../../src/create-mcp.js';
import { skillsConfigSchema } from '../../../src/config/schema.js';

const BODY = '# Instructions\nSummarize the document.\n';

let tmp: string;

async function writeSkill(root: string, name: string): Promise<void> {
  const dir = path.join(tmp, root, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n${BODY}`);
}

function config(over: Record<string, unknown>) {
  return skillsConfigSchema.parse({ enabled: true, scan: { enabled: true }, ...over });
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-roots-'));
  await writeSkill('ops', 'op-skill');
  await writeSkill('learned', 'note');
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('buildSkillRegistry agent roots', () => {
  it('holds a clean learn-root skill and serves the operator skill', async () => {
    const registry = await buildSkillRegistry(config({
      dirs: [path.join(tmp, 'ops'), path.join(tmp, 'learned')],
      learn: { dir: path.join(tmp, 'learned') },
    }));
    expect(registry?.catalog().map((s) => s.path)).toEqual(['op-skill']);
    expect(registry?.rejections).toEqual([expect.objectContaining({ path: 'note', reason: 'pending_review' })]);
  });

  it('serves the learn-root skill when no agent root is configured (operator unchanged)', async () => {
    const registry = await buildSkillRegistry(config({
      dirs: [path.join(tmp, 'ops'), path.join(tmp, 'learned')],
    }));
    expect(registry?.catalog().map((s) => s.path).sort()).toEqual(['note', 'op-skill']);
  });

  it('applies the same resolution to a relative learn dir and a relative skills.dirs entry', async () => {
    const rel = (dir: string): string => path.relative(process.cwd(), path.join(tmp, dir));
    const registry = await buildSkillRegistry(config({
      dirs: [rel('ops'), rel('learned')],
      learn: { dir: rel('learned') },
    }));
    expect(registry?.catalog().map((s) => s.path)).toEqual(['op-skill']);
    expect(registry?.rejections).toEqual([expect.objectContaining({ path: 'note', reason: 'pending_review' })]);
  });

  it('holds an import-root skill too', async () => {
    await writeSkill('imported', 'pulled');
    const registry = await buildSkillRegistry(config({
      dirs: [path.join(tmp, 'ops'), path.join(tmp, 'imported')],
      import: { dir: path.join(tmp, 'imported') },
    }));
    expect(registry?.catalog().map((s) => s.path)).toEqual(['op-skill']);
    expect(registry?.rejections).toEqual([expect.objectContaining({ path: 'pulled', reason: 'pending_review' })]);
  });
});
