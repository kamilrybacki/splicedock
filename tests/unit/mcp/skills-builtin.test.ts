// Builtin fallback tools for clients without the Skills extension:
// `skills__list` and `skills__get`. They reuse the SkillRegistry core, so the
// per-profile gating, limits and integrity checks are the same as the resource
// path. Absent a registry, neither tool is registered.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { SkillRegistry, type SkillSource, type SkillSourceEntry } from '../../../src/services/skills/base.js';
import {
  builtinTool,
  listedBuiltinTools,
  unregisterBuiltinTool,
} from '../../../src/services/mcp/adapters/express/tools/builtin.js';
import {
  SKILLS_GET_TOOL,
  SKILLS_LIST_TOOL,
  registerSkillsBuiltinTools,
} from '../../../src/services/mcp/adapters/express/tools/skills-builtin.js';
import { runWithCaller } from '../../../src/common/request/context.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha = (value: Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

class FakeSource implements SkillSource {
  entries: SkillSourceEntry[] = [];
  files = new Map<string, Uint8Array>();

  async scan(): Promise<readonly SkillSourceEntry[]> {
    return this.entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    const data = this.files.get(`${skillPath}\0${filePath}`);
    if (!data) throw new Error(`ENOENT: ${skillPath}/${filePath}`);
    return data;
  }

  async listDir(): Promise<readonly { name: string; kind: 'file' | 'directory' }[]> {
    return [];
  }
}

function seed(source: FakeSource, path: string, description: string, body?: string): void {
  const name = path.split('/').pop() ?? path;
  const content = body ?? `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;
  const files = {
    'SKILL.md': content,
    'references/a.md': `reference for ${name}\n`,
  };
  const entries = Object.entries(files).map(([filePath, text]) => {
    const bytes = enc(text);
    source.files.set(`${path}\0${filePath}`, bytes);
    return { path: filePath, digest: sha(bytes), size: bytes.byteLength };
  });
  source.entries.push({
    path,
    frontmatter: { name, description },
    files: entries,
  });
}

async function registry(): Promise<SkillRegistry> {
  const source = new FakeSource();
  seed(source, 'acme/billing/refunds', 'Process refunds');
  seed(source, 'acme/support/triage', 'Triage tickets');
  return SkillRegistry.create({ source });
}

function caller<T>(profile: string, fn: () => Promise<T>): Promise<T> {
  return runWithCaller({ profile, tokenId: 'token', authenticated: true }, fn);
}

const parse = (result: { content: Array<{ type: string; text?: string }> }): unknown =>
  JSON.parse(result.content[0]?.text ?? 'null');

afterEach(() => {
  unregisterBuiltinTool(SKILLS_LIST_TOOL);
  unregisterBuiltinTool(SKILLS_GET_TOOL);
});

describe('skills builtin tools', () => {
  it('registers neither tool when no registry is injected', () => {
    registerSkillsBuiltinTools(undefined);
    expect(builtinTool(SKILLS_LIST_TOOL)).toBeUndefined();
    expect(builtinTool(SKILLS_GET_TOOL)).toBeUndefined();
  });

  it('registers both tools as profile-gated tail tools', async () => {
    registerSkillsBuiltinTools({ registry: await registry() });
    expect(builtinTool(SKILLS_LIST_TOOL)?.profileGated).toBe(true);
    expect(builtinTool(SKILLS_GET_TOOL)?.profileGated).toBe(true);
    expect(builtinTool(SKILLS_LIST_TOOL)?.listPosition).toBe('tail');

    const tail = listedBuiltinTools('tail', (name) => name === SKILLS_LIST_TOOL);
    expect(tail.map((def) => def.name)).toEqual([SKILLS_LIST_TOOL]);
    expect(listedBuiltinTools('tail', () => false)).toEqual([]);
  });

  it('lists name, description and uri for every permitted skill', async () => {
    registerSkillsBuiltinTools({
      registry: await registry(),
      profileGlobs: () => ['acme/billing/**'],
    });
    const tool = builtinTool(SKILLS_LIST_TOOL);
    if (!tool) throw new Error('tool not registered');

    const result = await caller('coding', () => tool.call({}, {}));
    expect(result.isError).toBeFalsy();
    expect(parse(result)).toEqual({
      skills: [
        {
          name: 'refunds',
          description: 'Process refunds',
          uri: 'skill://acme/billing/refunds/SKILL.md',
        },
      ],
    });
  });

  it('serves no skills to a profile whose globs do not match', async () => {
    registerSkillsBuiltinTools({
      registry: await registry(),
      profileGlobs: (profile) => (profile === 'coding' ? ['acme/billing/**'] : []),
    });
    const tool = builtinTool(SKILLS_LIST_TOOL);
    if (!tool) throw new Error('tool not registered');

    const result = await caller('other', () => tool.call({}, {}));
    expect(parse(result)).toEqual({ skills: [] });
  });

  it('gets SKILL.md text plus the complete file manifest', async () => {
    registerSkillsBuiltinTools({
      registry: await registry(),
      profileGlobs: () => ['**'],
    });
    const tool = builtinTool(SKILLS_GET_TOOL);
    if (!tool) throw new Error('tool not registered');

    const result = await caller('coding', () =>
      tool.call({ uri: 'skill://acme/billing/refunds/SKILL.md' }, {}),
    );
    expect(result.isError).toBeFalsy();
    const payload = parse(result) as {
      uri: string;
      name: string;
      description: string;
      content: string;
      resources: Array<{ uri: string; digest: string; size: number }>;
    };
    expect(payload.uri).toBe('skill://acme/billing/refunds/SKILL.md');
    expect(payload.name).toBe('refunds');
    expect(payload.description).toBe('Process refunds');
    expect(payload.content).toContain('# refunds');
    expect(payload.resources.map((resource) => resource.uri)).toEqual([
      'skill://acme/billing/refunds/SKILL.md',
      'skill://acme/billing/refunds/references/a.md',
    ]);
    expect(payload.resources[0]?.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('refuses an unknown or ungated uri without revealing it', async () => {
    registerSkillsBuiltinTools({
      registry: await registry(),
      profileGlobs: () => ['acme/billing/**'],
    });
    const tool = builtinTool(SKILLS_GET_TOOL);
    if (!tool) throw new Error('tool not registered');

    for (const uri of [
      'skill://acme/support/triage/SKILL.md',
      'skill://acme/billing/refunds/nope.md',
      'not-a-skill-uri',
    ]) {
      const result = await caller('coding', () => tool.call({ uri }, {}));
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).not.toContain('support');
    }
  });

  it('rejects malformed arguments', async () => {
    registerSkillsBuiltinTools({ registry: await registry() });
    const tool = builtinTool(SKILLS_GET_TOOL);
    if (!tool) throw new Error('tool not registered');

    const result = await caller('coding', () => tool.call({}, {}));
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe('invalid input: uri is required');
  });

  it('removes both tools when the registry is withdrawn', async () => {
    registerSkillsBuiltinTools({ registry: await registry() });
    expect(builtinTool(SKILLS_LIST_TOOL)).toBeDefined();
    registerSkillsBuiltinTools(undefined);
    expect(builtinTool(SKILLS_LIST_TOOL)).toBeUndefined();
    expect(builtinTool(SKILLS_GET_TOOL)).toBeUndefined();
  });
});
