// A mail, a web page or an issue can contain an order, and the agent that reads it has other tools at hand to carry it out. So after
// text from outside, a call that changes something waits for a person (ADR 0024). While the switch is off, such calls are only counted.

import type { AfterOutsideText } from '../../contracts/outbound/after-outside-text.js';
import type { CallerKey, ChangeKind, Mark, OutsideTextRepository } from '../../contracts/outbound/outside-text.js';
import type { GuardCaller } from './call-guard.js';
import { guardOn } from './guard-switch.js';

export interface GuardedCall {
  readonly caller: GuardCaller;
  /** As the agent calls it. */
  readonly tool: string;
  /** The server, namespace or command that it belongs to. */
  readonly origin: string;
  /** Whether it changes something, and whether its result can have text that others have written. Absent if only the review of its server says so. */
  readonly changes?: boolean;
  readonly outsideText?: boolean;
  /** For a tool of an MCP server: its review, and the name that the tool has there. */
  readonly server?: { readonly subjectKey: string; readonly tool: string };
}

/** A script of Code Mode. It was written before it reads anything, so no text that it reads itself can have given it an order. */
export interface ScriptRun {
  /** What the caller had read before. */
  readonly before: Mark | null;
}

export interface ChangeOfCaller {
  readonly tool: string;
  readonly source: string;
  readonly kind: ChangeKind;
  readonly profile: string;
}

export interface ChangeLock {
  begin(caller: GuardCaller): Promise<ScriptRun>;
  /** Whether a call changes something after text from outside. Null: it runs as if there was no lock. */
  check(call: GuardedCall, how?: { readonly script?: ScriptRun; readonly simulated?: boolean }): Promise<AfterOutsideText | null>;
  /** The result of a call is about to reach the agent. False: it must not, because the calls after it couldn't be held. */
  received(call: GuardedCall): Promise<boolean>;
}

export interface ChangeLockDeps {
  readonly repo: OutsideTextRepository;
  readonly enabled: boolean | (() => Promise<boolean>);
  /** The switch. */
  readonly holds: () => Promise<boolean>;
  /** How long a text counts. The next one starts this time again. */
  readonly ttlMs: number;
  readonly now?: () => number;
  /** Observation only, like the counts in the database. */
  readonly onChange?: (change: ChangeOfCaller) => void;
  readonly onUnavailable?: (reason: string) => void;
}

const DAY_MS = 86_400_000;
export const dayOf = (now: number): number => Math.floor(now / DAY_MS);
/** Counts are kept for so many days. */
const KEPT_DAYS = 90;
/** An agent asks again and again while it waits for a person. That is still one call. */
const REMEMBERED = 1_000;
/** In a request, when nobody can say where the text came from. */
const SOMEWHERE = 'an unknown place';

const keyOf = ({ profile, agent, tokenId }: GuardCaller): CallerKey => ({ profile, agent: agent ?? '', tokenId: tokenId ?? '' });

export function createChangeLock({ repo, enabled, holds, ttlMs, now = Date.now, onChange, onUnavailable }: ChangeLockDeps): ChangeLock {
  const asked = new Set<string>();
  const unavailable = (error: unknown): void => { onUnavailable?.(error instanceof Error ? error.message : 'unknown'); };

  /** Never keeps a call from running. */
  async function count({ tool, caller }: GuardedCall, source: string, kind: ChangeKind): Promise<void> {
    try { onChange?.({ tool, source, kind, profile: caller.profile }); } catch { /* observation only */ }
    const day = dayOf(now());
    try { await repo.count({ day, source, tool, kind }, day - KEPT_DAYS); } catch (error) { unavailable(error); }
  }

  /** What the review says about a tool. As long as nobody has approved it, its answer is good for counting, and not for letting a call through. */
  async function changes({ changes: known, server }: GuardedCall, isHeld: boolean): Promise<boolean> {
    if (known !== undefined || server === undefined) return known ?? true;
    const tool = (await repo.server(server.subjectKey))?.tools.find(({ name }) => name === server.tool);
    return tool === undefined || tool.changes || (isHeld && !tool.approved);
  }

  return {
    async begin(caller) {
      if (!(await guardOn(enabled))) return { before: null };
      // Unreadable is as good as marked. Each call asks again.
      try { return { before: await repo.marked(keyOf(caller), now()) }; } catch { return { before: { source: SOMEWHERE, expiresAt: Number.POSITIVE_INFINITY } }; }
    },

    async check(call, { script, simulated = false } = {}) {
      if (call.changes === false || !(await guardOn(enabled))) return null;
      const isHeld = await holds();
      let source = SOMEWHERE;
      try {
        const mark = await repo.marked(keyOf(call.caller), now());
        if (mark === null) return null;
        source = mark.source;
        if (!(await changes(call, isHeld))) return null;
      } catch (error) {
        unavailable(error);
        if (!isHeld) return null;
      }
      if (script && (script.before === null || script.before.expiresAt <= now())) {
        return { source, holds: false, noted: () => { if (!simulated) void count(call, source, 'script'); } };
      }
      return {
        source, holds: isHeld,
        noted: request => {
          if (request === undefined) {
            if (!simulated) void count(call, source, 'counted');
          } else if (!asked.has(request)) {
            if (asked.size >= REMEMBERED) asked.clear();
            asked.add(request);
            void count(call, source, 'held');
          }
        },
      };
    },

    async received({ caller, origin, outsideText, server }) {
      if (outsideText === false || !(await guardOn(enabled))) return true;
      try {
        // Nobody has said: then it does.
        const brings = outsideText ?? (server ? await repo.bringsOutsideText(server.subjectKey) ?? true : false);
        if (brings) await repo.mark(keyOf(caller), { source: origin, expiresAt: now() + ttlMs });
        return true;
      } catch (error) {
        unavailable(error);
        return !(await holds());
      }
    },
  };
}
