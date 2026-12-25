// refresh() is serialized: overlapping callers share the in-flight scan and at
// most one follow-up runs, so scans never overlap and a stale scan never lands
// after a newer one.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SkillRegistry, type SkillSource, type SkillSourceEntry } from '../../../src/services/skills/base.js';

const enc = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha = (value: Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

function skill(name: string): SkillSourceEntry {
  const data = enc(`# ${name}\n`);
  return { path: name, frontmatter: { name, description: `${name} skill` }, files: [{ path: 'SKILL.md', digest: sha(data), size: data.byteLength }] };
}

interface Gate { release(): void; reached: Promise<void> }

/** A source whose every scan parks until the test releases it. */
function gatedSource(initial: string[]) {
  let names = initial;
  let active = 0;
  let maxActive = 0;
  let scans = 0;
  const gates: Gate[] = [];
  const failures = new Set<number>();
  const source: SkillSource = {
    async scan() {
      const index = scans++;
      active += 1;
      maxActive = Math.max(maxActive, active);
      const snapshot = names.map(skill);
      let release!: () => void;
      let reached!: () => void;
      const parked = new Promise<void>((resolve) => { release = resolve; });
      const reachedPromise = new Promise<void>((resolve) => { reached = resolve; });
      gates.push({ release, reached: reachedPromise });
      reached();
      await parked;
      active -= 1;
      if (failures.has(index)) throw new Error(`scan ${index} failed`);
      return snapshot;
    },
    async readFile() { return enc('x'); },
    async listDir() { return []; },
  };
  return {
    source,
    setNames(next: string[]) { names = next; },
    failScan(index: number) { failures.add(index); },
    get scans() { return scans; },
    get maxActive() { return maxActive; },
    gate(index: number) { return gates[index]!; },
    async releaseNext(index: number) { await this.gate(index).reached; this.gate(index).release(); },
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('SkillRegistry.refresh coalescing', () => {
  it('passes on that only late answers are wanted, unless somebody asked for a real scan meanwhile', async () => {
    const src = gatedSource(['alpha']);
    const asked: Array<boolean | undefined> = [];
    const registry = new SkillRegistry({
      source: { ...src.source, scan: (options) => { asked.push(options?.collect); return src.source.scan(); } },
    });
    const run = async (index: number, ...calls: Array<{ collect: true } | undefined>): Promise<void> => {
      const running = registry.refresh();
      await src.gate(index).reached;
      const queued = calls.map((options) => registry.refresh(options));
      await src.releaseNext(index);
      await tick();
      await src.releaseNext(index + 1);
      await Promise.all([running, ...queued]);
    };
    await run(0, { collect: true }, { collect: true });
    await run(2, { collect: true }, undefined);
    await run(4, undefined, { collect: true });
    expect(asked.map((collect) => collect === true)).toEqual([false, true, false, false, false, false]);

    const alone = registry.refresh({ collect: true });
    await src.releaseNext(6);
    await alone;
    expect(asked.at(-1)).toBe(true);
  });

  it('never scans concurrently and runs exactly one follow-up for three overlapping calls', async () => {
    const src = gatedSource(['alpha']);
    const registry = new SkillRegistry({ source: src.source });

    const first = registry.refresh();
    await src.gate(0)?.reached;
    await tick();
    src.setNames(['alpha', 'beta']); // a change made while scan 0 is mid-read
    const second = registry.refresh();
    const third = registry.refresh();
    await tick();
    expect(src.scans).toBe(1); // the follow-up waits for scan 0

    await src.releaseNext(0);
    await tick();
    await src.releaseNext(1);
    const results = await Promise.all([first, second, third]);

    expect(src.scans).toBe(2);
    expect(src.maxActive).toBe(1);
    expect(registry.catalog().map((row) => row.path)).toEqual(['alpha', 'beta']);
    expect(results[1]).toBe(results[2]);
    expect(results[0]).toEqual(results[1]);
  });

  it('does not let the slower first scan overwrite the newer catalog', async () => {
    const src = gatedSource(['old']);
    const registry = new SkillRegistry({ source: src.source });
    const first = registry.refresh();
    await src.gate(0)?.reached;
    await tick();
    src.setNames(['new']);
    const second = registry.refresh();
    await src.releaseNext(0);
    await tick();
    expect(registry.catalog().map((row) => row.path)).not.toEqual([]);
    await src.releaseNext(1);
    await Promise.all([first, second]);
    expect(registry.catalog().map((row) => row.path)).toEqual(['new']);
  });

  it('a call after everything settled starts a fresh scan', async () => {
    const src = gatedSource(['alpha']);
    const registry = new SkillRegistry({ source: src.source });
    const first = registry.refresh();
    await src.releaseNext(0);
    await first;
    const again = registry.refresh();
    await src.releaseNext(1);
    await again;
    expect(src.scans).toBe(2);
  });

  it('a failed scan rejects its caller and does not wedge later refreshes', async () => {
    const src = gatedSource(['alpha']);
    src.failScan(0);
    const registry = new SkillRegistry({ source: src.source });

    const first = registry.refresh();
    const firstOutcome = first.then(() => 'ok', (err: Error) => err.message);
    await src.releaseNext(0);
    expect(await firstOutcome).toBe('scan 0 failed');

    const next = registry.refresh();
    await src.releaseNext(1);
    await next;
    expect(registry.catalog().map((row) => row.path)).toEqual(['alpha']);
  });

  it('a failing follow-up rejects the joined callers, then recovers', async () => {
    const src = gatedSource(['alpha']);
    src.failScan(1);
    const registry = new SkillRegistry({ source: src.source });

    const first = registry.refresh();
    await src.gate(0)?.reached;
    await tick();
    const second = registry.refresh();
    const outcomes = Promise.all([
      first.then(() => 'ok', (err: Error) => err.message),
      second.then(() => 'ok', (err: Error) => err.message),
    ]);
    await src.releaseNext(0);
    await tick();
    await src.releaseNext(1);
    expect(await outcomes).toEqual(['scan 1 failed', 'scan 1 failed']);

    const third = registry.refresh();
    await src.releaseNext(2);
    await third;
    expect(src.scans).toBe(3);
    expect(src.maxActive).toBe(1);
  });

  it('does not start a second scan when refresh() lands in the microtask gap before the queued follow-up', async () => {
    const src = gatedSource(['alpha']);
    const registry = new SkillRegistry({ source: src.source });

    const first = registry.refresh();
    await src.gate(0)?.reached;
    const queued = registry.refresh(); // queues the follow-up behind scan 0
    const late: Promise<unknown>[] = [];
    // Probe every microtask depth right after scan 0 settles: one of them lands
    // between the in-flight run clearing itself and the follow-up starting.
    const probe = (depth: number): void => {
      if (depth > 12) return;
      void Promise.resolve().then(() => {
        late.push(registry.refresh());
        probe(depth + 1);
      });
    };
    void first.then(() => undefined, () => undefined);
    src.gate(0)?.release();
    probe(0);

    // Drain every scan the coalescer asks for, one at a time.
    for (let i = 1; i < 6; i += 1) {
      await tick();
      if (src.scans > i) await src.releaseNext(i);
    }
    await Promise.all([first, queued, ...late]);

    expect(src.maxActive).toBe(1);
  });
});
