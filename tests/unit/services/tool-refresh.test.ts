import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolRefreshService } from '../../../src/services/tools/refresh.js';

const mockResolve = vi.fn().mockResolvedValue(['10.0.0.1']);
const mockPickOne = vi.fn().mockReturnValue('10.0.0.1');
const mockRegistry = {
  replaceToolsForUpstream: vi.fn(),
};
const mockMetrics = {
  refreshSuccess: { inc: vi.fn() },
  refreshFailures: { inc: vi.fn() },
};
const mockLogger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };

const mockDriver = {
  connect: vi.fn().mockResolvedValue(undefined),
  listTools: vi.fn().mockResolvedValue([{ name: 'test-tool', description: 'desc', inputSchema: {} }]),
  disconnect: vi.fn().mockResolvedValue(undefined),
};

describe('ToolRefreshService', () => {
  const configs = [
    { type: 'mcp_proxy', name: 'seq', service_dns: 'seq.svc', port: 8000, refresh_interval_ms: 600_000 },
  ];

  let svc: ToolRefreshService;
  beforeEach(() => {
    vi.clearAllMocks();
    svc = new ToolRefreshService(
      configs as never,
      mockRegistry as never,
      { resolve: mockResolve, pickOne: mockPickOne } as never,
      mockMetrics as never,
      mockLogger as never,
      600_000,
      () => mockDriver,
    );
  });

  it('probeOnce fetches tools and populates registry', async () => {
    await svc.probeOnce();
    expect(mockDriver.connect).toHaveBeenCalled();
    expect(mockDriver.listTools).toHaveBeenCalled();
    expect(mockRegistry.replaceToolsForUpstream).toHaveBeenCalledWith(configs[0], expect.any(Array));
    expect(mockMetrics.refreshSuccess.inc).toHaveBeenCalledWith({ upstream: 'seq' });
  });

  it('start/stop setInterval lifecycle', async () => {
    vi.useFakeTimers();
    svc.start();
    vi.advanceTimersByTime(600_001);
    svc.stop();
    vi.useRealTimers();
  });

  it('refresh failure increments refreshFailures when DNS fails', async () => {
    mockResolve.mockRejectedValueOnce(new Error('dns fail'));
    await svc.probeOnce();
    expect(mockMetrics.refreshFailures.inc).toHaveBeenCalledWith({ upstream: 'seq' });
  });

  it('refresh failure increments refreshFailures when connect throws', async () => {
    mockDriver.connect.mockRejectedValueOnce(new Error('connect fail'));
    await svc.probeOnce();
    expect(mockMetrics.refreshFailures.inc).toHaveBeenCalledWith({ upstream: 'seq' });
    expect(mockDriver.disconnect).toHaveBeenCalled();
  });

  it('disconnect called even on listTools failure', async () => {
    mockDriver.listTools.mockRejectedValueOnce(new Error('list fail'));
    await svc.probeOnce();
    expect(mockDriver.disconnect).toHaveBeenCalled();
    expect(mockMetrics.refreshFailures.inc).toHaveBeenCalledWith({ upstream: 'seq' });
  });

  it('a probe requested while one is running is queued, not dropped, and coalesced to one follow-up', async () => {
    let release!: () => void;
    mockDriver.listTools.mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));
    const first = svc.probeOnce();
    await vi.waitFor(() => expect(mockDriver.listTools).toHaveBeenCalledTimes(1));
    const second = svc.probeOnce(); // e.g. a snapshot was just published
    const third = svc.probeOnce();
    expect(mockDriver.listTools).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second, third]);
    expect(mockDriver.listTools).toHaveBeenCalledTimes(2); // exactly one follow-up pass
  });

  it('the follow-up pass has finished when its caller is resolved', async () => {
    let release!: () => void;
    mockDriver.listTools.mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));
    const first = svc.probeOnce();
    await vi.waitFor(() => expect(mockDriver.listTools).toHaveBeenCalledTimes(1));
    const second = svc.probeOnce();
    release();
    await second;
    expect(mockDriver.listTools).toHaveBeenCalledTimes(2);
    await first;
  });

  it('is single-flight across the hand-off: a probe landing as a pass ends never overlaps the queued follow-up', async () => {
    let active = 0;
    let maxActive = 0;
    let total = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    mockDriver.listTools.mockImplementation(async () => {
      const n = ++total;
      active++;
      maxActive = Math.max(maxActive, active);
      if (n === 1) await gate; else await new Promise((r) => setTimeout(r, 5));
      active--;
      return [];
    });
    const first = svc.probeOnce();
    // A caller already waiting on the first pass re-probes the instant it settles. Its reaction is
    // registered before the follow-up is queued, so it runs in the hand-off gap (running cleared,
    // follow-up not yet started).
    const late: Promise<void>[] = [];
    void first.then(() => { late.push(svc.probeOnce()); });
    const queued = svc.probeOnce();
    release();
    await Promise.all([first, queued]);
    await Promise.all(late);
    expect(maxActive).toBe(1);
    expect(total).toBeGreaterThanOrEqual(2);
    mockDriver.listTools.mockReset();
    mockDriver.listTools.mockResolvedValue([{ name: 'test-tool', description: 'desc', inputSchema: {} }]);
  });

  it('never discovers the same upstream twice at once, so a late empty result cannot overlap a good one', async () => {
    let release!: () => void;
    mockDriver.listTools.mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));
    const pass = svc.probeOnce();
    await vi.waitFor(() => expect(mockDriver.listTools).toHaveBeenCalledTimes(1));
    const one = svc.refreshOne(configs[0] as never);
    await new Promise((r) => setTimeout(r, 5));
    expect(mockDriver.listTools).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([pass, one]);
    expect(mockDriver.listTools).toHaveBeenCalledTimes(2);
    // The later discovery is the one that stays registered.
    expect(mockRegistry.replaceToolsForUpstream).toHaveBeenLastCalledWith(configs[0], [expect.objectContaining({ name: 'test-tool' })]);
  });
});
