// ADR 0015 slice 2: the agent supplies name, description, body and extra text
// files; the server composes SKILL.md itself and enforces the text-only rule.

import { describe, expect, it } from 'vitest';
import { composeLearnBundle, LEARN_LIMITS, type LearnDraft } from '../../../src/services/skills/learn-bundle.js';
import { parseSkillFrontmatter } from '../../../src/services/skills/adapters/fs/frontmatter.js';

const base: LearnDraft = { name: 'note-taker', description: 'Takes notes.', body: '# Steps\nWrite it down.\n', files: [] };
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('composeLearnBundle', () => {
  it('composes a SKILL.md whose frontmatter name and description come from the arguments', () => {
    const result = composeLearnBundle(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const skillMd = result.files.find((f) => f.path === 'SKILL.md');
    const text = decode(skillMd?.bytes ?? new Uint8Array());
    expect(parseSkillFrontmatter(text)).toEqual({ name: 'note-taker', description: 'Takes notes.' });
    expect(text.endsWith('# Steps\nWrite it down.\n')).toBe(true);
  });

  it('keeps a description with YAML-significant characters a plain string', () => {
    const description = 'Use: a "quoted" thing # not a comment';
    const result = composeLearnBundle({ ...base, description });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const fm = parseSkillFrontmatter(decode(result.files[0]?.bytes ?? new Uint8Array()));
    expect(fm).toEqual({ name: 'note-taker', description });
  });

  it.each([
    ['newline', 'one\ntwo'],
    ['carriage return', 'one\rtwo'],
    ['frontmatter delimiter', 'a --- b\n---'],
    ['control character', 'bad\u0007bell'],
    ['empty', '   '],
    ['too long', 'x'.repeat(1025)],
  ])('rejects a description with %s', (_label, description) => {
    const result = composeLearnBundle({ ...base, description });
    expect(result).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it.each(['Bad Name', '../escape', 'a/b', '', 'UPPER', '-lead', 'x'.repeat(65)])('rejects the name %j', (name) => {
    expect(composeLearnBundle({ ...base, name })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('accepts extra .md and .txt files in subdirectories', () => {
    const result = composeLearnBundle({
      ...base,
      files: [{ path: 'references/a.md', content: 'a' }, { path: 'notes.txt', content: 'b' }],
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.files.map((f) => f.path).sort()).toEqual(['SKILL.md', 'notes.txt', 'references/a.md']);
  });

  it.each([
    'script.sh', 'run.py', 'data.json', 'image.png', 'noext', 'a.md.exe', 'A.MD',
    '.hidden.md', 'dir/.hidden.txt', '.git/config.md', '../x.md', '/abs.md', 'a\\b.md', 'a//b.md',
    'SKILL.md', 'skill.md', 'Skill.MD', 'sub/SKILL.md',
  ])('rejects the extra file path %j', (p) => {
    expect(composeLearnBundle({ ...base, files: [{ path: p, content: 'x' }] })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('rejects duplicate, case-folded duplicate and file/dir conflicting paths', () => {
    const dup = composeLearnBundle({ ...base, files: [{ path: 'a.md', content: '1' }, { path: 'a.md', content: '2' }] });
    const fold = composeLearnBundle({ ...base, files: [{ path: 'a.md', content: '1' }, { path: 'a.txt', content: '2' }, { path: 'dir/b.md', content: '3' }, { path: 'Dir/c.md', content: '4' }] });
    expect(dup).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(fold).toMatchObject({ ok: false, code: 'invalid_input' });
    const conflict = composeLearnBundle({ ...base, files: [{ path: 'a.md', content: '1' }, { path: 'a.md/b.md', content: '2' }] });
    expect(conflict).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('allows at most 10 files including SKILL.md', () => {
    const nine = Array.from({ length: LEARN_LIMITS.maxFiles - 1 }, (_, i) => ({ path: `f${i}.md`, content: 'x' }));
    expect(composeLearnBundle({ ...base, files: nine }).ok).toBe(true);
    expect(composeLearnBundle({ ...base, files: [...nine, { path: 'extra.md', content: 'x' }] })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('caps the total at 64 KB measured in UTF-8 bytes', () => {
    const fits = composeLearnBundle({ ...base, body: 'a'.repeat(LEARN_LIMITS.maxTotalBytes - 200) });
    expect(fits.ok).toBe(true);
    const over = composeLearnBundle({ ...base, body: 'a'.repeat(LEARN_LIMITS.maxTotalBytes) });
    expect(over).toMatchObject({ ok: false, code: 'invalid_input' });
    // 3-byte characters: 30k characters is 90k bytes.
    const wide = composeLearnBundle({ ...base, files: [{ path: 'w.md', content: '€'.repeat(30_000) }] });
    expect(wide).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('rejects NUL bytes in any content', () => {
    expect(composeLearnBundle({ ...base, body: 'a\u0000b' })).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(composeLearnBundle({ ...base, files: [{ path: 'a.md', content: 'a\u0000b' }] })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('rejects an empty body', () => {
    expect(composeLearnBundle({ ...base, body: '  \n' })).toMatchObject({ ok: false, code: 'invalid_input' });
  });
});
