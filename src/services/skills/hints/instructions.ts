// Ranked skill block for the `initialize` instructions (ADR 0019 section 3).

import { hintDescription, hintName } from './text.js';
import type { HintedSkill, HintSnapshot } from './types.js';

/** At most this many skills get a description, however large the budget. */
export const MAX_DESCRIBED = 8;

const HEADER = 'Skills available to this profile, most relevant first:';
const FOOTER = 'Call skills__list to see what each covers and skills__get to read one before starting work it matches.';
const OTHERS = 'Other skills: ';

/** A skill the profile can read, as the catalog lists it (eligible or not). */
export interface VisibleSkill {
  readonly uri: string;
  readonly name: string;
}

export interface InstructionsInput {
  readonly visible: readonly VisibleSkill[];
  readonly snapshot: HintSnapshot;
  /** Tool names this profile can see; coverage counts linked tools inside it. */
  readonly profileTools: ReadonlySet<string>;
  /** Reads in the last 24 hours, by skill path. */
  readonly reads: ReadonlyMap<string, number>;
  readonly budget: number;
}

export interface RankedInstructions {
  readonly text: string;
  /** Skills that got a description, for metrics. */
  readonly described: readonly HintedSkill[];
}

interface Ranked {
  readonly uri: string;
  readonly name: string;
  readonly hinted: HintedSkill | undefined;
  readonly coverage: number;
  readonly reads: number;
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function rank(input: InstructionsInput): Ranked[] {
  const rows = input.visible
    .map((skill): Ranked => {
      const hinted = input.snapshot.byUri.get(skill.uri);
      return {
        uri: skill.uri,
        name: hintName(skill.name),
        hinted,
        coverage: hinted === undefined ? 0 : hinted.tools.filter((tool) => input.profileTools.has(tool)).length,
        reads: hinted === undefined ? 0 : (input.reads.get(hinted.path) ?? 0),
      };
    })
    .filter((row) => row.name !== '');
  return rows.sort((a, b) =>
    Number(b.hinted?.pinned ?? false) - Number(a.hinted?.pinned ?? false)
    || b.coverage - a.coverage
    || b.reads - a.reads
    // An eligible skill outranks an ineligible one of equal standing, so names
    // the catalog cannot describe never crowd out ones it can.
    || Number(b.hinted !== undefined) - Number(a.hinted !== undefined)
    || byName(a.name, b.name)
    || byName(a.uri, b.uri));
}

/**
 * The ranked block, or undefined when it would add nothing over today's plain
 * name list (no eligible skill to describe, or a budget too small to fit one).
 * `budget` bounds the whole text, header and footer included.
 */
export function buildRankedInstructions(input: InstructionsInput): RankedInstructions | undefined {
  const rows = rank(input);
  let room = input.budget - HEADER.length - FOOTER.length - 2; // two newlines around the body
  const described: string[] = [];
  const describedSkills: HintedSkill[] = [];
  const rest: string[] = [];

  // Once a skill that should be described does not fit, nothing ranked below it
  // is described either: pins come first, so an overflowing pin drops to
  // name-only and the budget is spent in rank order.
  // While any skill may still end up in the name-only line, room is kept for at
  // least `Other skills: (+N more)`, so the text never exceeds the budget.
  const reserveFor = OTHERS.length + ` (+${rows.length} more)`.trim().length + 1;
  let spent = false;
  rows.forEach((row, index) => {
    const describable = describedSkills.length < MAX_DESCRIBED && row.hinted !== undefined;
    const description = describable ? hintDescription((row.hinted as HintedSkill).description) : '';
    const line = `- ${row.name}: ${description}`;
    const othersPending = rest.length > 0 || index < rows.length - 1;
    const reserve = othersPending ? reserveFor : 0;
    if (description !== '' && !spent && line.length + 1 + reserve <= room) {
      described.push(line);
      describedSkills.push(row.hinted as HintedSkill);
      room -= line.length + 1;
    } else {
      if (description !== '') spent = true;
      rest.push(row.name);
    }
  });
  if (describedSkills.length === 0) return undefined;

  const lines = [HEADER, ...described];
  const others = fitNames(rest, room - OTHERS.length - 1);
  if (others !== undefined) lines.push(`${OTHERS}${others}`);
  lines.push(FOOTER);
  return { text: lines.join('\n'), described: describedSkills };
}

/** Comma-joined names that fit in `room`, with a `(+N more)` tail for the rest. */
export function fitNames(names: readonly string[], room: number): string | undefined {
  if (names.length === 0) return undefined;
  // Everything fits: no tail, so none is reserved.
  const all = names.join(', ');
  if (all.length <= room) return all;
  const tailFor = (left: number): string => (left > 0 ? ` (+${left} more)` : '');
  const kept: string[] = [];
  let used = 0;
  for (const name of names) {
    const cost = name.length + (kept.length > 0 ? 2 : 0);
    // Room for the tail the names left after this one would need; the last name needs none.
    const reserve = tailFor(names.length - kept.length - 1).length;
    if (used + cost + reserve > room) break;
    kept.push(name);
    used += cost;
  }
  if (kept.length === 0) {
    const tail = tailFor(names.length).trim();
    return tail.length <= room ? tail : undefined;
  }
  return kept.join(', ') + tailFor(names.length - kept.length);
}

/**
 * True when the pinned skills alone cannot all be described inside the budget
 * (or exceed the description cap). Used for the one-time load warning.
 */
export interface PinCandidate {
  readonly name: string;
  readonly description: string;
  readonly pinned: boolean;
}

export function pinsOverflow(skills: Iterable<PinCandidate>, budget: number): boolean {
  const pinned = [...skills]
    .filter((skill) => skill.pinned)
    .map((skill) => ({ name: hintName(skill.name), description: hintDescription(skill.description) }))
    .filter((skill) => skill.name !== '' && skill.description !== '');
  if (pinned.length > MAX_DESCRIBED) return true;
  const used = pinned.reduce((sum, skill) => sum + `- ${skill.name}: ${skill.description}`.length + 1, 0);
  return used > budget - HEADER.length - FOOTER.length - 2;
}
