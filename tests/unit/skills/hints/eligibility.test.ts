// ADR 0019 eligibility guard. Hints describe and link only operator-curated,
// first-party skills: `origin === 'operator' && !thirdParty`. Both fields are
// set by source adapters, never read from content. This file pins what every
// adapter sets, so a new adapter (or a changed one) cannot start feeding
// agent-authored or third-party text into tool descriptions unnoticed.

import { promises as fs, readdirSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpstreamSkillClient } from '../../../../src/contracts/outbound/upstreams/skills.js';
import { createBundledSkillSource } from '../../../../src/services/skills/adapters/bundled/dockwatch-authoring.js';
import { createFsSkillSource } from '../../../../src/services/skills/adapters/fs/index.js';
import { createUpstreamSkillSource } from '../../../../src/services/skills/adapters/upstream/source.js';
import { SkillRegistry, type SkillSource } from '../../../../src/services/skills/base.js';
import { createCompositeSkillSource } from '../../../../src/services/skills/composite.js';
import { isEligible } from '../../../../src/services/skills/hints/index.js';

const ADAPTERS_DIR = path.resolve(__dirname, '../../../../src/services/skills/adapters');

/**
 * Every adapter directory and what it means for hints. Adding a directory
 * fails this test until its origin/thirdParty behaviour is decided here and
 * pinned below.
 */
const ADAPTERS: Readonly<Record<string, string>> = {
  bundled: 'first-party skills shipped in the image: operator, eligible',
  fs: 'operator roots eligible; import/learn roots carry their agent origin',
  repository: 'review store only, not a skill source',
  upstream: 'third-party MCP servers: thirdParty, never eligible',
};

const skillMd = (name: string, body = 'Use vault__read.\n'): string =>
  `---\nname: ${name}\ndescription: ${name} skill\n---\n\n${body}`;

let tmp: string;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hint-eligibility-')));
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

async function putSkill(root: string, name: string): Promise<void> {
  await fs.mkdir(path.join(root, name), { recursive: true });
  await fs.writeFile(path.join(root, name, 'SKILL.md'), skillMd(name));
}

function fakeUpstream(name: string): UpstreamSkillClient {
  const uri = `skill://${name}/SKILL.md`;
  const bytes = new TextEncoder().encode(skillMd(name));
  return {
    supportsSkills: () => true,
    listSkills: async () => [{ uri, resources: [{ uri }] }],
    readSkillFile: async (asked) => {
      if (asked !== uri) throw new Error(`missing ${asked}`);
      return bytes;
    },
  };
}

async function served(source: SkillSource): Promise<Map<string, boolean>> {
  const registry = await SkillRegistry.create({ source });
  return new Map(registry.servedSkills().map((skill) => [skill.path, isEligible(skill)]));
}

describe('hint eligibility by adapter', () => {
  it('every adapter directory is classified', () => {
    const dirs = readdirSync(ADAPTERS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(dirs).toEqual(Object.keys(ADAPTERS).sort());
  });

  it('the rule itself: only operator and first-party', () => {
    const base = { path: 'p', uri: 'skill://p/SKILL.md', name: 'p', description: '', skillMdDigest: '', frontmatter: {} };
    expect(isEligible({ ...base, origin: 'operator', thirdParty: false })).toBe(true);
    expect(isEligible({ ...base, origin: 'operator', thirdParty: true })).toBe(false);
    expect(isEligible({ ...base, origin: 'import', thirdParty: false })).toBe(false);
    expect(isEligible({ ...base, origin: 'learn', thirdParty: false })).toBe(false);
  });

  it('fs: an operator root is eligible; import and learn roots carry their origin', async () => {
    const operatorDir = path.join(tmp, 'operator');
    const importDir = path.join(tmp, 'imported');
    const learnDir = path.join(tmp, 'learned');
    await Promise.all([putSkill(operatorDir, 'ops'), putSkill(importDir, 'imp'), putSkill(learnDir, 'lrn')]);
    const source = createFsSkillSource({ roots: [operatorDir, importDir, learnDir], importDir, learnDir });

    const origins = new Map((await source.scan()).map((entry) => [entry.path, entry.origin ?? 'operator']));
    expect(origins).toEqual(new Map([['ops', 'operator'], ['imp', 'import'], ['lrn', 'learn']]));
    for (const entry of await source.scan()) expect(entry.thirdParty).toBeUndefined();

    // Agent-authored skills wait for review, so only the operator one serves here.
    expect(await served(source)).toEqual(new Map([['ops', true]]));
  });

  it('upstream: every entry is thirdParty and never eligible, also through the composite', async () => {
    const upstream = createUpstreamSkillSource({ client: fakeUpstream('remote') });
    const entries = await upstream.scan();
    expect(entries.map((entry) => [entry.path, entry.thirdParty, entry.origin])).toEqual([['remote', true, undefined]]);
    expect(await served(upstream)).toEqual(new Map([['remote', false]]));

    const composite = createCompositeSkillSource([{ namespace: 'up', source: upstream, label: 'up' }]);
    expect(await served(composite)).toEqual(new Map([['up/remote', false]]));
  });

  it('bundled: first-party skills shipped in the image are eligible', async () => {
    const bundled = createBundledSkillSource();
    const entries = await bundled.scan();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.origin ?? 'operator').toBe('operator');
      expect(entry.thirdParty).toBeUndefined();
    }
    for (const eligible of (await served(bundled)).values()) expect(eligible).toBe(true);
  });
});
