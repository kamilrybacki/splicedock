// A skill source on another server that is slow or silent: a scan gives up waiting, not the answer.

import { describe, expect, it, vi } from 'vitest';
import type { SkillSource, SkillSourceEntry } from '../../../../src/services/skills/base.js';
import { createPatientSkillSource } from '../../../../src/services/skills/patient-source.js';

const entry = (path: string): SkillSourceEntry => ({ path, frontmatter: { name: path, description: path }, files: [] });

/** Each scan waits until the test ends it. */
function setup(patienceMs = 10) {
  const scans: Array<{ answer(paths: string[]): void; fail(message: string): void }> = [];
  const inner: SkillSource = {
    scan: () => new Promise((resolve, reject) => {
      scans.push({ answer: (paths) => resolve(paths.map(entry)), fail: (message) => reject(new Error(message)) });
    }),
    readFile: async (skill, file) => new TextEncoder().encode(`${skill}/${file}`),
    listDir: async (skill, dir) => [{ name: `${skill}:${dir}`, kind: 'file' }],
  };
  const onLate = vi.fn();
  const source = createPatientSkillSource(inner, { patienceMs, onLate });
  const names = async (): Promise<string[]> => (await source.scan()).map(({ path }) => path);
  /** A scan that the server answers in time. */
  const inTime = async (paths: string[]): Promise<string[]> => {
    const scan = names();
    scans.at(-1)!.answer(paths);
    return scan;
  };
  return { source, scans, onLate, names, inTime };
}

describe('createPatientSkillSource', () => {
  it('passes a scan through that ends in time', async () => {
    const { onLate, inTime, source } = setup();
    expect(await inTime(['a', 'b'])).toEqual(['a', 'b']);
    expect(await inTime(['b'])).toEqual(['b']);
    expect(onLate).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await source.readFile('a', 'SKILL.md'))).toBe('a/SKILL.md');
    expect(await source.listDir('a', 'docs')).toEqual([{ name: 'a:docs', kind: 'file' }]);
  });

  it('passes a failure through', async () => {
    const { names, scans, inTime } = setup();
    const scan = names();
    scans[0]!.fail('connection refused');
    await expect(scan).rejects.toThrow('connection refused');
    expect(await inTime(['a'])).toEqual(['a']);
  });

  it('gives up waiting for the first scan, starts no other beside it, and returns its result once it came', async () => {
    const { names, scans, onLate, inTime } = setup();
    await expect(names()).rejects.toThrow('no answer within 10 ms; the skills follow when it comes');
    await expect(names()).rejects.toThrow('still no answer');
    expect(scans).toHaveLength(1);
    expect(onLate).not.toHaveBeenCalled();

    scans[0]!.answer(['a']);
    await vi.waitFor(() => { expect(onLate).toHaveBeenCalledTimes(1); });
    expect(await names()).toEqual(['a']);
    expect(scans).toHaveLength(1);

    expect(await inTime(['a', 'b'])).toEqual(['a', 'b']); // from here on as usual
    expect(scans).toHaveLength(2);
  });

  it('returns the skills of the last complete scan while a later one is slow', async () => {
    const { names, scans, onLate, inTime } = setup();
    await inTime(['a']);
    expect(await names()).toEqual(['a']);
    expect(await names()).toEqual(['a']);
    expect(scans).toHaveLength(2);
    scans[1]!.answer(['b']);
    await vi.waitFor(() => { expect(onLate).toHaveBeenCalledTimes(1); });
    expect(await names()).toEqual(['b']);
  });

  it('asks no server again when only late answers are collected', async () => {
    const { source, scans, inTime, names } = setup();
    const collect = async (): Promise<string[]> => (await source.scan({ collect: true })).map(({ path }) => path);
    await inTime(['a']);
    expect(await collect()).toEqual(['a']);
    expect(scans).toHaveLength(1);

    expect(await names()).toEqual(['a']); // slow
    expect(await collect()).toEqual(['a']); // still no answer
    scans[1]!.answer(['b']);
    await vi.waitFor(async () => { expect(await collect()).toEqual(['b']); });
    expect(await collect()).toEqual(['b']);
    expect(scans).toHaveLength(2);

    const failing = names();
    scans[2]!.fail('connection refused');
    await expect(failing).rejects.toThrow('connection refused');
    await expect(collect()).rejects.toThrow('connection refused');
    expect(scans).toHaveLength(3);
  });

  it('drops the skills when the slow scan ends with an error, and does not ask again by itself', async () => {
    const { names, scans, onLate, inTime } = setup();
    await inTime(['a']);
    expect(await names()).toEqual(['a']);
    scans[1]!.fail('Request timed out');
    await vi.waitFor(() => { expect(onLate).toHaveBeenCalledTimes(1); });
    await expect(names()).rejects.toThrow('Request timed out');
    expect(scans).toHaveLength(2);
    await expect(names()).rejects.toThrow('no answer within 10 ms'); // nothing left to show meanwhile
    expect(scans).toHaveLength(3);
  });
});
