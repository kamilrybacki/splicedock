// Core of "withdraw a served skill" for the admin UI.
//
// Withdrawing never deletes: the adapter moves the skill directory into the
// writable root's `.trash`, so an operator can put it back by hand. The core
// owns validation and the outcome shape; the adapter owns the move.
//
// A name is a SINGLE path segment of the writable root. Dot-prefixed names
// (`.trash`, `.staging`) are never withdrawable. Messages are fixed strings:
// nothing from the filesystem (absolute paths) reaches a client.

import { isSafeRelativePath } from './paths.js';

export type SkillWithdrawErrorKind = 'read-only' | 'io' | 'not-directory';

/** Thrown by a store. Carries only a kind; fs messages hold absolute paths. */
export class SkillWithdrawError extends Error {
  constructor(readonly kind: SkillWithdrawErrorKind) {
    super(`skill withdraw failed: ${kind}`);
    this.name = 'SkillWithdrawError';
  }
}

export interface SkillWithdrawStore {
  /** Resolves to the trash entry's BASENAME, or undefined when there is no such directory. */
  withdraw(name: string): Promise<string | undefined>;
  /** Names of the plain directories in the writable root. */
  list(): Promise<readonly string[]>;
}

export interface WithdrawRegistryPort {
  refresh(): Promise<unknown>;
  catalog(): readonly { path: string }[];
  readonly rejections: readonly { path: string }[];
}

export type SkillWithdrawOutcome =
  | {
      ok: true;
      name: string;
      trashEntry: string;
      state: 'withdrawn' | 'still_served';
      message?: string;
      refreshFailed?: boolean;
    }
  | { ok: false; status: 400 | 404 | 409 | 500 | 503; code: string; message: string };

export interface SkillWithdrawer {
  withdraw(name: string): Promise<SkillWithdrawOutcome>;
  /** Skills `withdraw` can move: the ones that live in the writable root. */
  withdrawable(): Promise<readonly string[]>;
}

export interface SkillWithdrawDeps {
  store: SkillWithdrawStore;
  registry: WithdrawRegistryPort;
}

type Failure = Extract<SkillWithdrawOutcome, { ok: false }>;

function fail(status: Failure['status'], code: string, message: string): Failure {
  return { ok: false, status, code, message };
}

function isWithdrawableName(name: string): boolean {
  return typeof name === 'string' && isSafeRelativePath(name) && !name.includes('/') && !name.startsWith('.');
}

function mapStoreError(err: unknown): Failure {
  if (err instanceof SkillWithdrawError) {
    if (err.kind === 'not-directory') {
      return fail(409, 'not_withdrawable', 'This skill is not a plain directory and cannot be withdrawn here.');
    }
    if (err.kind === 'read-only') {
      return fail(503, 'read_only', 'The skills directory is read-only.');
    }
  }
  return fail(500, 'withdraw_failed', 'Could not withdraw the skill. Check the gateway logs.');
}

function knownToRegistry(registry: WithdrawRegistryPort, name: string): boolean {
  return registry.catalog().some((s) => s.path === name) || registry.rejections.some((r) => r.path === name);
}

async function refreshQuietly(registry: WithdrawRegistryPort): Promise<boolean> {
  try {
    await registry.refresh();
    return true;
  } catch {
    return false;
  }
}

export function createSkillWithdrawer(deps: SkillWithdrawDeps): SkillWithdrawer {
  const { store, registry } = deps;

  async function withdraw(name: string): Promise<SkillWithdrawOutcome> {
    if (!isWithdrawableName(name)) {
      return fail(400, 'invalid_name', 'Not a valid skill name.');
    }
    let trashEntry: string | undefined;
    try {
      trashEntry = await store.withdraw(name);
    } catch (err) {
      return mapStoreError(err);
    }
    if (trashEntry === undefined) {
      return knownToRegistry(registry, name)
        ? fail(409, 'not_withdrawable', 'This skill is served from another directory, not the writable one.')
        : fail(404, 'not_found', 'No such skill.');
    }
    const refreshed = await refreshQuietly(registry);
    if (!refreshed) {
      return {
        ok: true,
        name,
        trashEntry,
        state: 'withdrawn',
        refreshFailed: true,
        message: 'Withdrawn, but the rescan failed. Rescan to update the list.',
      };
    }
    if (registry.catalog().some((s) => s.path === name)) {
      return {
        ok: true,
        name,
        trashEntry,
        state: 'still_served',
        message: 'Moved to trash, but a skill with this name is still served from another directory.',
      };
    }
    return { ok: true, name, trashEntry, state: 'withdrawn' };
  }

  return { withdraw, withdrawable: async () => (await store.list()).filter(isWithdrawableName) };
}
