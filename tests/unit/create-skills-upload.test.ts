// Composition-root supplier behind POST /admin/skills/upload: decides whether
// upload is wired at all, which root it writes to, and the route's body limit.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSkillsUpload } from '../../src/create-skills-upload.js';
import { uploadBodyLimit } from '../../src/services/skills/upload.js';

const b64 = (value: string): string => Buffer.from(value).toString('base64');

function registry() {
  const calls = { refresh: 0 };
  return {
    calls,
    port: {
      refresh: async () => {
        calls.refresh += 1;
      },
      catalog: () => [] as { path: string; digest: string }[],
      rejections: [] as never[],
    },
  };
}

function skills(over: Record<string, unknown> = {}, upload: Record<string, unknown> = { enabled: true }) {
  return { enabled: true, dirs: ['/unused'], maxFiles: 10, maxTotalBytes: 3000, scan: { enabled: true }, upload, ...over } as never;
}

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-supplier-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('createSkillsUpload', () => {
  it('is undefined when skills are disabled', () => {
    expect(createSkillsUpload({ skills: skills({ enabled: false }), registry: registry().port })).toBeUndefined();
  });

  it('is undefined when upload is disabled (the default)', () => {
    expect(createSkillsUpload({ skills: skills({}, { enabled: false }), registry: registry().port })).toBeUndefined();
  });

  it('is undefined when there is no registry to refresh', () => {
    expect(createSkillsUpload({ skills: skills(), registry: undefined })).toBeUndefined();
  });

  it('exposes the limits and the formula-derived body limit', () => {
    const port = createSkillsUpload({ skills: skills({ dirs: [root] }), registry: registry().port });
    expect(port?.limits).toEqual({ maxFiles: 10, maxTotalBytes: 3000 });
    expect(port?.bodyLimit).toBe(uploadBodyLimit({ maxFiles: 10, maxTotalBytes: 3000 }));
  });

  it('writes to the first dir by default and refreshes the registry', async () => {
    const reg = registry();
    const port = createSkillsUpload({ skills: skills({ dirs: [root, '/other'] }), registry: reg.port });
    const result = await port?.upload({
      name: 'alpha',
      replace: false,
      files: [{ path: 'SKILL.md', b64: b64('---\nname: alpha\ndescription: d\n---\n\nbody\n') }],
    });
    expect(result).toMatchObject({ ok: true, name: 'alpha' });
    expect((await fs.stat(path.join(root, 'alpha/SKILL.md'))).isFile()).toBe(true);
    expect(reg.calls.refresh).toBe(1);
  });

  it('writes to upload.dir when configured', async () => {
    const second = path.join(root, 'second');
    await fs.mkdir(second);
    const port = createSkillsUpload({
      skills: skills({ dirs: ['/first', second] }, { enabled: true, dir: second }),
      registry: registry().port,
    });
    await port?.upload({
      name: 'beta',
      replace: false,
      files: [{ path: 'SKILL.md', b64: b64('---\nname: beta\ndescription: d\n---\n\nbody\n') }],
    });
    expect((await fs.stat(path.join(second, 'beta/SKILL.md'))).isFile()).toBe(true);
  });

  it('is undefined when there is nowhere to write (no dirs and no upload.dir)', () => {
    expect(createSkillsUpload({ skills: skills({ dirs: [] }), registry: registry().port })).toBeUndefined();
  });

  it('takes upload.dir even when dirs is empty', () => {
    const port = createSkillsUpload({
      skills: skills({ dirs: [] }, { enabled: true, dir: root }),
      registry: registry().port,
    });
    expect(port).toBeDefined();
  });

  it('wires the scan requirement: with scan off a non-clean bundle is refused, a clean one is served', async () => {
    const reg = registry();
    const port = createSkillsUpload({
      skills: skills({ dirs: [root], scan: { enabled: false } }),
      registry: reg.port,
    });
    const odd = await port?.upload({
      name: 'odd',
      replace: false,
      files: [
        { path: 'SKILL.md', b64: b64('---\nname: odd\ndescription: d\n---\n\nbody\n') },
        { path: 'blob.bin', b64: Buffer.from([0, 1, 2, 255, 254, 0]).toString('base64') },
      ],
    });
    expect(odd).toMatchObject({ ok: false, status: 422, code: 'scan_required' });
    await expect(fs.stat(path.join(root, 'odd'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(reg.calls.refresh).toBe(0);

    const clean = await port?.upload({
      name: 'clean',
      replace: false,
      files: [{ path: 'SKILL.md', b64: b64('---\nname: clean\ndescription: d\n---\n\nbody\n') }],
    });
    expect(clean).toMatchObject({ ok: true, name: 'clean' });
  });
});
