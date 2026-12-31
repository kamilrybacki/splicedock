import type { CliProfile } from '../cli/profiles/index.js';
import { canonicalizeCommandPath } from '../cli/commands/known.js';
import { extractSubcommandPaths, flagTableFor, invocationFlagTable, type FlagOverrides } from '../cli/flags/arity.js';
import { classifyOperation, matchVerb } from './classify.js';
import { TABLES } from './tables.js';

/**
 * Whether a command line only looks something up, which is what the table calls `benign`.
 *
 * For a CLI with a profile, a flag that is not in the table doesn't matter: Splicedock knows which of its flags take a value, and none
 * of them makes a verb write that only reads. All ways to read the command line have to end at such a verb. A CLI without a profile
 * could have a flag that writes a file or runs a program, as git has, so for it every flag has to be in the table.
 */
export function onlyReads(command: string, argv: readonly string[], profile?: CliProfile, flags?: FlagOverrides): boolean {
  if (classifyOperation(command, argv).class === 'benign') return true;
  const table = Object.hasOwn(TABLES, command) ? TABLES[command] : undefined;
  if (!profile || !table) return false;
  const paths = extractSubcommandPaths(argv, invocationFlagTable(profile, argv, flagTableFor(profile, flags))) ?? [];
  return paths.length > 0 && paths.every(path => {
    const known = canonicalizeCommandPath(path, profile.knownCommands);
    return known !== null && matchVerb(table, known)?.entry.class === 'benign';
  });
}
