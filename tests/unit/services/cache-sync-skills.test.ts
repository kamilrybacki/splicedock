import { describe, it, expect, vi } from 'vitest';
import { CacheSync } from '../../../src/services/runtime/base.js';
import type { RuntimeFingerprint } from '../../../src/services/database/adapters/store.js';
import type { InvalidationBus, InvalidationMessage, MessageHandler, ResyncHandler } from '../../../src/contracts/outbound/invalidation/bus.js';

const fp: RuntimeFingerprint = { tools: 't1', profiles: 'p1', policy: 'o1' };

class FakeBus implements InvalidationBus {
  readonly replicaId = 'self';
  messages: MessageHandler[] = [];
  resyncs: ResyncHandler[] = [];
  onMessage(h: MessageHandler): void { this.messages.push(h); }
  onResync(h: ResyncHandler): void { this.resyncs.push(h); }
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async publish(): Promise<void> {}
  async emit(m: InvalidationMessage): Promise<void> { for (const h of this.messages) await h(m); }
  async resync(): Promise<void> { for (const h of this.resyncs) await h(); }
}

function make(reloadSkills?: () => Promise<unknown>) {
  const warn = vi.fn();
  const deps = {
    reloadTools: vi.fn(async () => {}),
    reloadProfiles: vi.fn(async () => {}),
    invalidatePolicy: vi.fn(),
    fingerprint: vi.fn(async () => fp),
    log: { info: vi.fn(), warn },
    reconcileIntervalMs: 1000,
    ...(reloadSkills ? { reloadSkills } : {}),
  };
  return { sync: new CacheSync(deps), deps, warn };
}

describe('CacheSync skills kind', () => {
  it('a skills message reloads the skill catalog and nothing else', async () => {
    const reloadSkills = vi.fn(async () => {});
    const { sync, deps } = make(reloadSkills);
    await sync.applyMessage({ kind: 'skills', origin: 'B' });
    expect(reloadSkills).toHaveBeenCalledTimes(1);
    expect(deps.reloadProfiles).not.toHaveBeenCalled();
    expect(deps.reloadTools).not.toHaveBeenCalled();
    expect(deps.invalidatePolicy).not.toHaveBeenCalled();
  });

  it('a resync also reloads skills', async () => {
    const reloadSkills = vi.fn(async () => {});
    const { sync } = make(reloadSkills);
    const bus = new FakeBus();
    sync.attach(bus);
    await bus.resync();
    expect(reloadSkills).toHaveBeenCalledTimes(1);
  });

  it('a skills message arriving through the bus is applied', async () => {
    const reloadSkills = vi.fn(async () => {});
    const { sync } = make(reloadSkills);
    const bus = new FakeBus();
    sync.attach(bus);
    await bus.emit({ kind: 'skills', origin: 'B' });
    expect(reloadSkills).toHaveBeenCalledTimes(1);
  });

  it('a failing skills reload is logged without the message leaking a token and never rejects', async () => {
    const { sync, warn } = make(async () => { throw new Error('scan exploded'); });
    await expect(sync.applyMessage({ kind: 'skills', origin: 'B' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('cache reload failed', expect.objectContaining({ kind: 'skills' }));
  });

  it('a failing skills reload does not break the other kinds on resync', async () => {
    const { sync, deps } = make(async () => { throw new Error('boom'); });
    const bus = new FakeBus();
    sync.attach(bus);
    await expect(bus.resync()).resolves.toBeUndefined();
    expect(deps.reloadTools).toHaveBeenCalledTimes(1);
    expect(deps.reloadProfiles).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when skills are not enabled (no reloadSkills dep)', async () => {
    const { sync, deps } = make();
    await sync.applyMessage({ kind: 'skills', origin: 'B' });
    expect(deps.reloadProfiles).not.toHaveBeenCalled();
  });

  it('does not make a skills message reload skills twice when coalesced bursts arrive', async () => {
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { sync } = make(async () => { runs += 1; if (runs === 1) await gate; });
    const first = sync.applyMessage({ kind: 'skills', origin: 'B' });
    const burst = [1, 2, 3].map(() => sync.applyMessage({ kind: 'skills', origin: 'B' }));
    release();
    await Promise.all([first, ...burst]);
    expect(runs).toBe(2);
  });
});
