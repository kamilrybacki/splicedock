import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolRefreshService } from '../../../src/services/tools/refresh.js';

const mockResolve = vi.fn().mockResolvedValue(['10.0.0.1']);
const mockPickOne = vi.fn().mockReturnValue('10.0.0.1');
const mockRegistry = {
  replaceToolsForUpstream: vi.fn((): string[] => []),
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
    expect(mockRegistry.replaceToolsForUpstream).toHaveBeenCalledWith(configs[0], expect.any(Array), ['seq']);
    expect(mockMetrics.refreshSuccess.inc).toHaveBeenCalledWith({ upstream: 'seq' });
  });

  it('logs the tools whose name belongs to something else', async () => {
    mockRegistry.replaceToolsForUpstream.mockReturnValueOnce(['seq__search']);
    await svc.probeOnce();
    expect(mockLogger.warn).toHaveBeenCalledExactlyOnceWith('refresh_names_taken', { upstream: 'seq', tools: ['seq__search'] });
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
});

describe('ToolRefreshService with a server that does not answer', () => {
  const upstream = (name: string) => ({ type: 'mcp_proxy', name, service_dns: `${name}.svc`, port: 8000 });
  const PATIENCE = 40;

  /** Servers answer at once, except the ones in `silent`: those wait until `answer(name)`. */
  function setup(names: string[], silent: string[], patience = PATIENCE) {
    const configs = names.map(upstream);
    const found: string[] = [];
    const opened: string[] = [];
    const waiting = new Map<string, () => void>();
    const svc = new ToolRefreshService(
      configs as never,
      { replaceToolsForUpstream: (cfg: { name: string }) => { found.push(cfg.name); return []; } } as never,
      { resolve: async () => ['10.0.0.1'] } as never,
      mockMetrics as never, mockLogger as never, 600_000,
      (cfg) => ({
        connect: () => {
          opened.push(cfg.name);
          return silent.includes(cfg.name) ? new Promise<void>((resolve) => { waiting.set(cfg.name, resolve); }) : Promise.resolve();
        },
        listTools: async () => [],
        disconnect: async () => undefined,
      }),
      patience,
    );
    return { svc, configs, found, opened, answer: (name: string) => { waiting.get(name)!(); } };
  }
  const elapsed = async (work: Promise<unknown>): Promise<number> => { const start = performance.now(); await work; return performance.now() - start; };

  beforeEach(() => { vi.clearAllMocks(); });

  it('finds the tools of the others, stops waiting, and adds its tools when it answers', async () => {
    const { svc, found, answer } = setup(['silent', 'works'], ['silent']);
    const probe = svc.probeOnce();
    await vi.waitFor(() => { expect(found).toEqual(['works']); });
    await probe;
    expect(found).toEqual(['works']);
    expect(mockLogger.warn).toHaveBeenCalledWith('refresh_slow', { upstream: 'silent', waited_ms: PATIENCE });
    answer('silent');
    await vi.waitFor(() => { expect(found).toEqual(['works', 'silent']); });
  });

  it('does not wait again for a check that is late already', async () => {
    const { svc, opened, found, answer } = setup(['silent', 'works'], ['silent'], 400);
    await svc.probeOnce();
    expect(await elapsed(svc.probeOnce())).toBeLessThan(300);
    expect(opened).toEqual(['silent', 'works', 'silent', 'works']); // the server is asked again all the same
    expect(found).toEqual(['works', 'works']);
    answer('silent');
    await vi.waitFor(() => { expect(found).toEqual(['works', 'works', 'silent']); });
  });

  it('gives a call that needs a new check its answer although an older one hangs', async () => {
    const silent = ['a'];
    const { svc, configs, found, opened } = setup(['a'], silent, 400);
    void svc.probeOnce();
    await vi.waitFor(() => { expect(opened).toEqual(['a']); });
    silent.pop(); // its connection is dead, but the server answers a new one
    expect(await elapsed(svc.refreshOne(configs[0] as never))).toBeLessThan(350);
    expect(found).toEqual(['a']);
    // Now nothing waits for the dead one any more.
    expect(await elapsed(svc.refreshOne(configs[0] as never))).toBeLessThan(150);
    expect(found).toEqual(['a', 'a']);
  });

  it('keeps the newest answer when an older one comes last', async () => {
    const lists: Array<(tools: string[]) => void> = [];
    const registered: string[][] = [];
    const configs = [upstream('a')];
    const svc = new ToolRefreshService(
      configs as never,
      { replaceToolsForUpstream: (_: unknown, tools: string[]) => { registered.push(tools); return []; } } as never,
      { resolve: async () => ['10.0.0.1'] } as never,
      mockMetrics as never, mockLogger as never, 600_000,
      () => ({ connect: async () => undefined, listTools: () => new Promise((resolve) => { lists.push(resolve as never); }), disconnect: async () => undefined }),
      PATIENCE,
    );
    await svc.probeOnce();
    const second = svc.refreshOne(configs[0] as never);
    await vi.waitFor(() => { expect(lists).toHaveLength(2); });
    lists[1]!(['new']);
    await second;
    lists[0]!(['old']);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    expect(registered).toEqual([['new']]);
  });

  it('checks one upstream at a time while it is not late, also when it is asked for alone', async () => {
    const { svc, configs, opened, answer } = setup(['a', 'b'], ['a']);
    void svc.probeOnce();
    await vi.waitFor(() => { expect(opened).toEqual(['a', 'b']); });
    const alone = svc.refreshOne(configs[0] as never);
    expect(opened).toEqual(['a', 'b']);
    answer('a');
    await vi.waitFor(() => { expect(opened).toEqual(['a', 'b', 'a']); });
    answer('a');
    await alone;
  });

  it('drops the late answer of an upstream that was removed or edited meanwhile', async () => {
    const { svc, configs, found, opened, answer } = setup(['old', 'works'], ['old']);
    await svc.probeOnce();
    void svc.probeOnce(); // asks for one more check of the old settings
    await vi.waitFor(() => { expect(opened).toEqual(['old', 'works', 'old', 'works']); });
    configs[0] = upstream('old');
    answer('old');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    expect(found).toEqual(['works', 'works']);
  });

  it('goes on with the timer, but leaves out an upstream whose check has just begun', async () => {
    const { svc, opened } = setup(['silent', 'works'], ['silent']);
    vi.useFakeTimers();
    try {
      svc.start();
      vi.advanceTimersByTime(599_990);
      void svc.probeOnce();
      await vi.advanceTimersByTimeAsync(5);
      expect(opened).toEqual(['silent', 'works']);
      await vi.advanceTimersByTimeAsync(10);
      expect(opened).toEqual(['silent', 'works', 'works']);
      await vi.advanceTimersByTimeAsync(600_000); // a check that hangs does not end the refreshes
      expect(opened).toEqual(['silent', 'works', 'works', 'silent', 'works']);
    } finally {
      svc.stop();
      vi.useRealTimers();
    }
  });
});
