import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spillResultFiles, safeFileName, base64DecodedSize, RESULT_FILE_KIND } from '../../../src/services/upstreams/adapters/mcp/result-files.js';
import { textOf } from '../../helpers/content.js';

// Synthetic bytes only: no real artifacts, no network.
const bytes = Buffer.from('synthetic-artifact-bytes\n'.repeat(20));
const sha = createHash('sha256').update(bytes).digest('hex');
const blobBlock = (meta: Record<string, unknown> = {}) => ({
  type: 'resource',
  resource: { uri: 'compool://job/j1/artifact/metrics.json', mimeType: 'application/json', blob: bytes.toString('base64'), _meta: meta },
});

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'rf-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const spill = async (...args: Parameters<typeof spillResultFiles>) => (await spillResultFiles(...args)).release();
const cfg = (over = {}) => ({ dir: join(dir, 'out'), max_bytes: 1000, max_total_bytes: 2000, ...over });

describe('spillResultFiles', () => {
  it('writes the blob, verifies sha256 and returns a small reference', async () => {
    const r = await spill({ content: [{ type: 'text', text: 'ok' }, blobBlock({ name: 'metrics.json', sha256: sha })] }, cfg());
    expect(r.isError).toBeUndefined();
    const ref = JSON.parse(textOf(r, 1));
    expect(ref).toMatchObject({ kind: RESULT_FILE_KIND, size_bytes: bytes.length, sha256: sha, sha256_verified: true, mime_type: 'application/json', name: 'metrics.json' });
    expect(await readFile(ref.path)).toEqual(bytes);
    expect((await stat(ref.path)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(r)).not.toContain(bytes.toString('base64'));
  });

  it('drops structuredContent that duplicates the spilled blob (FastMCP typed returns)', async () => {
    const block = blobBlock({ name: 'metrics.json', sha256: sha });
    const r = await spill({ content: [block], structuredContent: block }, cfg());
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(bytes.toString('base64'));
  });

  it('keeps structuredContent that does not carry the blob', async () => {
    const r = await spill({ content: [blobBlock()], structuredContent: { note: 'small' } }, cfg());
    expect(r.structuredContent).toEqual({ note: 'small' });
  });

  it('reports sha256_verified false when upstream declares none', async () => {
    const r = await spill({ content: [blobBlock()] }, cfg());
    const ref = JSON.parse(textOf(r, 0));
    expect(ref.sha256_verified).toBe(false);
    expect(ref.sha256).toBe(sha);
  });

  it('rejects a sha256 mismatch and keeps no file', async () => {
    const r = await spill({ content: [blobBlock({ sha256: 'a'.repeat(64) })] }, cfg());
    expect(r.isError).toBe(true);
    expect(textOf(r, 0)).toContain('sha256 mismatch');
    expect(await readdir(join(dir, 'out'))).toEqual([]);
  });

  it('rejects an oversized blob before decoding', async () => {
    const r = await spill({ content: [blobBlock()] }, cfg({ max_bytes: 10 }));
    expect(r.isError).toBe(true);
    expect(textOf(r, 0)).toContain('max_bytes');
  });

  it('enforces the total cap and removes earlier files', async () => {
    const r = await spill({ content: [blobBlock(), blobBlock({ name: 'b' })] }, cfg({ max_bytes: 1000, max_total_bytes: bytes.length + 5 }));
    expect(r.isError).toBe(true);
    expect(await readdir(join(dir, 'out'))).toEqual([]);
  });

  it('rejects invalid base64', async () => {
    const r = await spill({ content: [{ type: 'resource', resource: { uri: 'x', blob: '!!!!' } }] }, cfg());
    expect(r.isError).toBe(true);
  });

  it('never lets an upstream name escape the directory', async () => {
    const r = await spill({ content: [blobBlock({ name: '../../etc/passwd' })] }, cfg());
    const ref = JSON.parse(textOf(r, 0));
    expect(ref.path.startsWith(join(dir, 'out') + '/')).toBe(true);
    expect(ref.name).toBe('passwd');
  });

  it('passes text-only and error results through untouched', async () => {
    const text = { content: [{ type: 'text', text: 'hi' }] };
    expect(await spill(text, cfg())).toBe(text);
    const err = { content: [blobBlock()], isError: true };
    expect(await spill(err, cfg())).toBe(err);
  });

  it('keeps a file that an earlier result refers to, when a later result fails or is withdrawn', async () => {
    const first = await spill({ content: [blobBlock()] }, cfg());
    const files = await readdir(join(dir, 'out'));
    const failed = await spill({ content: [blobBlock(), blobBlock({ name: 'new' }), blobBlock({ sha256: 'a'.repeat(64) })] }, cfg());
    expect(failed.isError).toBe(true);
    expect(await readdir(join(dir, 'out'))).toEqual(files);
    const withdrawn = await spillResultFiles({ content: [blobBlock(), blobBlock({ name: 'new' })] }, cfg());
    expect(await readdir(join(dir, 'out'))).toHaveLength(3);
    await withdrawn.discard();
    expect(await readdir(join(dir, 'out'))).toEqual(files);
    expect(await readFile(JSON.parse(textOf(first, 0)).path)).toEqual(bytes);
  });

  it('stores the same file for several results at once', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => spill({ content: [blobBlock()] }, cfg())));
    expect(results.map(({ isError }) => isError)).toEqual(Array(8).fill(undefined));
    expect(await readdir(join(dir, 'out'))).toHaveLength(1);
  });

  it('keeps a new file for one result when another one with the same file fails at the same time', async () => {
    for (let round = 0; round < 20; round++) {
      const [good, bad, withdrawn] = await Promise.all([
        spill({ content: [blobBlock({ name: `r${round}` })] }, cfg()),
        spill({ content: [blobBlock({ name: `r${round}` }), blobBlock({ sha256: 'a'.repeat(64) })] }, cfg()),
        spillResultFiles({ content: [blobBlock({ name: `r${round}` })] }, cfg()),
      ]);
      await withdrawn.discard();
      expect([good.isError, bad.isError]).toEqual([undefined, true]);
      expect(await readFile(JSON.parse(textOf(good, 0)).path)).toEqual(bytes);
    }
    expect(await readdir(join(dir, 'out'))).toHaveLength(20);
  });

  it('fails when a file cannot get its name, and leaves no temporary file', async () => {
    const spilled = await spillResultFiles({ content: [blobBlock()] }, cfg());
    const path = join(dir, 'out', `${sha}-metrics.json`);
    await mkdir(path);
    expect((await spilled.release()).isError).toBe(true);
    expect(await readdir(join(dir, 'out'))).toEqual([`${sha}-metrics.json`]);
  });

  it('spills image blocks too', async () => {
    const r = await spill({ content: [{ type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }] }, cfg());
    expect(JSON.parse(textOf(r, 0)).mime_type).toBe('image/png');
  });
});

describe('helpers', () => {
  it('computes decoded size', () => {
    for (const n of [0, 1, 2, 3, 10, 100]) expect(base64DecodedSize(Buffer.alloc(n).toString('base64'))).toBe(n);
  });
  it('sanitizes names', () => {
    expect(safeFileName('a b/../.hidden')).toBe('.hidden'.replace(/^\./, '') );
    expect(safeFileName(undefined)).toBe('artifact');
  });
});
