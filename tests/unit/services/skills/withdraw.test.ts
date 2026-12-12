import { describe, expect, it, vi } from 'vitest';
import {
  SkillWithdrawError,
  createSkillWithdrawer,
  type SkillWithdrawStore,
  type WithdrawRegistryPort,
} from '../../../../src/services/skills/withdraw.js';

function setup(opts: {
  store?: Partial<SkillWithdrawStore>;
  catalog?: { path: string }[];
  rejections?: { path: string }[];
  refresh?: () => Promise<unknown>;
} = {}) {
  const withdraw = vi.fn<(name: string) => Promise<string | undefined>>(async () => 'foo-1-abcd1234');
  const store: SkillWithdrawStore = { withdraw, ...opts.store } as SkillWithdrawStore;
  let catalog = opts.catalog ?? [{ path: 'foo' }];
  const refresh = vi.fn(opts.refresh ?? (async () => {
    catalog = [];
  }));
  const registry: WithdrawRegistryPort = {
    refresh,
    catalog: () => catalog,
    rejections: opts.rejections ?? [],
  };
  return { withdrawer: createSkillWithdrawer({ store, registry }), withdraw, refresh };
}

describe('createSkillWithdrawer', () => {
  it('withdraws, refreshes and reports withdrawn', async () => {
    const { withdrawer, withdraw, refresh } = setup();
    const outcome = await withdrawer.withdraw('foo');
    expect(outcome).toEqual({ ok: true, name: 'foo', trashEntry: 'foo-1-abcd1234', state: 'withdrawn' });
    expect(withdraw).toHaveBeenCalledWith('foo');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each(['', 'a/b', '../x', '.trash', '.staging', '.hidden', 'a\\b', 'x/..', '/abs'])(
    'rejects the invalid name %j with 400 and never touches the store',
    async (name) => {
      const { withdrawer, withdraw } = setup();
      const outcome = await withdrawer.withdraw(name);
      expect(outcome).toMatchObject({ ok: false, status: 400, code: 'invalid_name' });
      expect(withdraw).not.toHaveBeenCalled();
    },
  );

  it('404 when the store has no such directory and the registry does not know it', async () => {
    const { withdrawer } = setup({ store: { withdraw: async () => undefined }, catalog: [] });
    expect(await withdrawer.withdraw('foo')).toMatchObject({ ok: false, status: 404, code: 'not_found' });
  });

  it('409 not_withdrawable when the registry serves it from elsewhere', async () => {
    const { withdrawer } = setup({ store: { withdraw: async () => undefined } });
    expect(await withdrawer.withdraw('foo')).toMatchObject({ ok: false, status: 409, code: 'not_withdrawable' });
  });

  it('409 not_withdrawable when the name is a rejected (blocked) skill elsewhere', async () => {
    const { withdrawer } = setup({
      store: { withdraw: async () => undefined },
      catalog: [],
      rejections: [{ path: 'foo' }],
    });
    expect(await withdrawer.withdraw('foo')).toMatchObject({ ok: false, status: 409, code: 'not_withdrawable' });
  });

  it('maps store errors: not-directory 409, read-only 503, io 500', async () => {
    const cases: Array<['not-directory' | 'read-only' | 'io', number]> = [
      ['not-directory', 409],
      ['read-only', 503],
      ['io', 500],
    ];
    for (const [kind, status] of cases) {
      const { withdrawer } = setup({
        store: {
          withdraw: async () => {
            throw new SkillWithdrawError(kind);
          },
        },
      });
      expect(await withdrawer.withdraw('foo')).toMatchObject({ ok: false, status });
    }
  });

  it('turns an unexpected store throw into a generic 500 with no message leak', async () => {
    const { withdrawer } = setup({
      store: {
        withdraw: async () => {
          throw new Error('boom /srv/secret/path');
        },
      },
    });
    const outcome = await withdrawer.withdraw('foo');
    expect(outcome).toMatchObject({ ok: false, status: 500, code: 'withdraw_failed' });
    expect(JSON.stringify(outcome)).not.toContain('/srv/secret');
  });

  it('a refresh failure still reports ok with refreshFailed (no rollback)', async () => {
    const { withdrawer } = setup({
      refresh: async () => {
        throw new Error('scan exploded');
      },
    });
    const outcome = await withdrawer.withdraw('foo');
    expect(outcome).toMatchObject({ ok: true, name: 'foo', refreshFailed: true });
  });

  it('reports still_served when the path survives the refresh (duplicate in another root)', async () => {
    const { withdrawer } = setup({ refresh: async () => undefined });
    const outcome = await withdrawer.withdraw('foo');
    expect(outcome).toMatchObject({ ok: true, state: 'still_served' });
    expect((outcome as { message?: string }).message).toMatch(/still/i);
  });
});
