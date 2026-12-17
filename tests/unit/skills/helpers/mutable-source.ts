// A mutable in-memory SkillSource for tests that change the source between a
// read and a refresh. `put` rewrites one skill; `onRead` observes every read
// and may mutate the source or return replacement bytes.

import { createHash } from 'node:crypto';
import type { SkillSource, SkillSourceEntry } from '../../../../src/services/skills/base.js';

export const enc = (value: string): Uint8Array => new TextEncoder().encode(value);

export const sha = (value: Uint8Array): string =>
  `sha256:${createHash('sha256').update(value).digest('hex')}`;

export type FileMap = Readonly<Record<string, string | Uint8Array>>;

export const skillMd = (name: string, body = `# ${name}\n`): string =>
  `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}`;

/** An entry's frontmatter as a record; tests only ever store objects there. */
export function frontmatterOf(entry: SkillSourceEntry): Record<string, unknown> {
  const { frontmatter } = entry;
  if (typeof frontmatter !== 'object' || frontmatter === null || Array.isArray(frontmatter)) {
    throw new Error(`test skill ${entry.path} has no frontmatter object`);
  }
  return { ...frontmatter };
}

export class MutableSource implements SkillSource {
  entries: SkillSourceEntry[] = [];
  files = new Map<string, Uint8Array>();
  /** Every `readFile` call, in order, as `<skillPath>/<file>`. */
  reads: string[] = [];
  /** Runs before a read is answered; a returned value replaces the bytes. */
  onRead?: (skillPath: string, file: string, index: number) => Promise<Uint8Array | undefined> | undefined;

  /** Add or replace a skill; the manifest is computed from the given bytes. */
  put(path: string, files: FileMap, frontmatterName?: string): void {
    const name = frontmatterName ?? path.split('/').pop() ?? path;
    for (const key of [...this.files.keys()]) {
      if (key.startsWith(`${path}\0`)) this.files.delete(key);
    }
    const listed = Object.entries(files).map(([filePath, content]) => {
      const bytes = typeof content === 'string' ? enc(content) : content;
      this.files.set(`${path}\0${filePath}`, bytes);
      return { path: filePath, digest: sha(bytes), size: bytes.byteLength };
    });
    const entry: SkillSourceEntry = {
      path,
      frontmatter: { name, description: `${name} skill` },
      files: listed,
    };
    this.entries = [...this.entries.filter((existing) => existing.path !== path), entry];
  }

  remove(path: string): void {
    this.entries = this.entries.filter((entry) => entry.path !== path);
  }

  async scan(): Promise<readonly SkillSourceEntry[]> {
    return this.entries;
  }

  async readFile(skillPath: string, filePath: string): Promise<Uint8Array> {
    const index = this.reads.length;
    this.reads.push(`${skillPath}/${filePath}`);
    const replacement = await this.onRead?.(skillPath, filePath, index);
    if (replacement) return replacement;
    const data = this.files.get(`${skillPath}\0${filePath}`);
    if (!data) throw new Error(`ENOENT: ${skillPath}/${filePath}`);
    return data;
  }

  async listDir(): Promise<readonly { name: string; kind: 'file' | 'directory' }[]> {
    return [];
  }
}
