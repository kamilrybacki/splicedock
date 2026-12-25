// Composition-root suppliers behind the Contents viewer and POST /admin/skills/withdraw.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSkillsContents } from '../../src/create-skills-contents.js';
import { createSkillsWithdraw } from '../../src/create-skills-withdraw.js';

function registry() {
  const calls = { refresh: 0 };
  return {
    calls,
    port: {
      refresh: async () => {
        calls.refresh += 1;
      },
      catalog: () => [] as { path: string }[],
      rejections: [] as { path: string }[],
    },
  };
}

function skills(over: Record<string, unknown> = {}, upload: Record<string, unknown> = { enabled: true }) {
  return { enabled: true, dirs: ['/unused'], upload, ...over } as never;
}

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-wd-supplier-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('createSkillsContents', () => {
  const reg = { get: () => ({ resources: [] }), readFile: async () => ({ bytes: new Uint8Array(), mimeType: 'text/plain' }) };

  it('is undefined when skills are disabled', () => {
    expect(createSkillsContents({ skills: { enabled: false } as never, registry: reg })).toBeUndefined();
  });

  it('is undefined without a registry', () => {
    expect(createSkillsContents({ skills: { enabled: true } as never, registry: undefined })).toBeUndefined();
  });

  it('is available with skills on, independent of the upload switch', () => {
    const port = createSkillsContents({ skills: { enabled: true } as never, registry: reg });
    expect(typeof port?.list).toBe('function');
    expect(typeof port?.read).toBe('function');
  });
});

describe('createSkillsWithdraw', () => {
  it('is undefined when skills are disabled', () => {
    expect(createSkillsWithdraw({ skills: skills({ enabled: false }), registry: registry().port })).toBeUndefined();
  });

  it('is undefined when upload is disabled (the default)', () => {
    expect(createSkillsWithdraw({ skills: skills({}, { enabled: false }), registry: registry().port })).toBeUndefined();
  });

  it('is undefined without a registry', () => {
    expect(createSkillsWithdraw({ skills: skills(), registry: undefined })).toBeUndefined();
  });

  it('is undefined when there is no directory at all', () => {
    expect(createSkillsWithdraw({ skills: skills({ dirs: [] }), registry: registry().port })).toBeUndefined();
  });

  it('moves a skill from the first dir to .trash and refreshes the registry', async () => {
    await fs.mkdir(path.join(root, 'alpha'));
    await fs.writeFile(path.join(root, 'alpha', 'SKILL.md'), '# a');
    const reg = registry();
    const port = createSkillsWithdraw({ skills: skills({ dirs: [root, '/other'] }), registry: reg.port });
    const outcome = await port?.withdraw('alpha');
    expect(outcome).toMatchObject({ ok: true, name: 'alpha', state: 'withdrawn' });
    await expect(fs.stat(path.join(root, 'alpha'))).rejects.toThrow();
    expect((await fs.readdir(path.join(root, '.trash'))).length).toBe(1);
    expect(reg.calls.refresh).toBe(1);
  });

  it('honours skills.upload.dir over dirs[0]', async () => {
    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-wd-other-'));
    try {
      await fs.mkdir(path.join(other, 'beta'));
      await fs.writeFile(path.join(other, 'beta', 'SKILL.md'), '# b');
      const port = createSkillsWithdraw({
        skills: skills({ dirs: [root, other] }, { enabled: true, dir: other }),
        registry: registry().port,
      });
      expect(await port?.withdraw('beta')).toMatchObject({ ok: true, name: 'beta' });
    } finally {
      await fs.rm(other, { recursive: true, force: true });
    }
  });

  it('lists only the plain directories of the writable root', async () => {
    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-wd-other-'));
    try {
      await fs.mkdir(path.join(root, 'alpha'));
      await fs.mkdir(path.join(root, '.trash'));
      await fs.mkdir(path.join(other, 'beta'));
      await fs.symlink(path.join(other, 'beta'), path.join(root, 'linked'));
      await fs.writeFile(path.join(root, 'notes.md'), 'x');
      const port = createSkillsWithdraw({ skills: skills({ dirs: [root, other] }), registry: registry().port });
      expect(await port?.withdrawable()).toEqual(['alpha']);
    } finally {
      await fs.rm(other, { recursive: true, force: true });
    }
  });

  it('is 404 for an unknown name', async () => {
    const port = createSkillsWithdraw({ skills: skills({ dirs: [root] }), registry: registry().port });
    expect(await port?.withdraw('ghost')).toMatchObject({ ok: false, status: 404, code: 'not_found' });
  });
});
