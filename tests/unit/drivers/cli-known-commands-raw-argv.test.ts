// With known_subcommands: enforce, aliases are canonicalised for subcommand
// path rules only. deny_args, deny_args_regex and deny_argv_regex always see
// the argv exactly as it was sent.
import { describe, expect, it } from 'vitest';

import { compilePolicy, evaluatePolicy } from '../../../src/services/policy/cli/rules.js';
import type { CliToolPolicy } from '../../../src/config/types.js';
import { cliProfile } from '../../helpers/cli-profiles.js';

const mk = (p: Partial<CliToolPolicy>) =>
  compilePolicy({ max_args: 256, audit: false, ...p } as CliToolPolicy, {
    profile: cliProfile('gh'),
    knownSubcommands: 'enforce',
  });

// `gh ext uninstall x` is `gh extension remove x`.
const ALIASED = ['ext', 'uninstall', 'x'];

describe('raw argv for token and regex rules under known_subcommands: enforce', () => {
  it('deny_args matches the spelling sent, not the canonical name', () => {
    expect(evaluatePolicy(ALIASED, mk({ deny_args: ['uninstall'] })).ok).toBe(false);
    expect(evaluatePolicy(ALIASED, mk({ deny_args: ['remove'] })).ok).toBe(true);
  });

  it('deny_args_regex matches the spelling sent, not the canonical name', () => {
    expect(evaluatePolicy(ALIASED, mk({ deny_args_regex: ['^uninstall$'] })).ok).toBe(false);
    expect(evaluatePolicy(ALIASED, mk({ deny_args_regex: ['^remove$'] })).ok).toBe(true);
  });

  it('deny_argv_regex sees the joined raw argv', () => {
    expect(evaluatePolicy(ALIASED, mk({ deny_argv_regex: ['ext uninstall'] })).ok).toBe(false);
    expect(evaluatePolicy(ALIASED, mk({ deny_argv_regex: ['extension remove'] })).ok).toBe(true);
  });

  it('subcommand path rules still see the canonical names', () => {
    const d = evaluatePolicy(ALIASED, mk({ deny_subcommand_paths: [['extension', 'remove']] }));
    expect(d.ok).toBe(false);
  });
});
