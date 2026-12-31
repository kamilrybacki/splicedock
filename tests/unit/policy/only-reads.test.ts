import { describe, expect, it } from 'vitest';
import { onlyReads } from '../../../src/services/policy/classify/index.js';
import { ghProfile } from '../../../src/services/policy/cli/profiles/gh.js';
import { kubectlProfile } from '../../../src/services/policy/cli/profiles/kubectl.js';

const line = (text: string): string[] => text.split(' ');

describe('onlyReads', () => {
  it.each([
    'issue list', 'issue list --label bug --state all --limit 30', 'pr view 12 --comments', '-R kamil/app pr view 12', 'pr ls', 'search issues crash --owner kamil', 'release view v1 --json body',
    'run view 1 --log-failed', 'repo view --web',
  ])('takes gh %s for a look', text => {
    expect(onlyReads('gh', line(text), ghProfile)).toBe(true);
  });

  it.each([
    'pr merge 12', 'issue comment 1 --body list', 'api repos/a/b/issues', 'api -X POST repos/a/b/issues', 'gist create a.txt', 'issue', '--repo pr list', 'pr --unknown list', 'extension exec list', 'nothing list',
  ])('takes gh %s for a change', text => {
    expect(onlyReads('gh', line(text), ghProfile)).toBe(false);
  });

  it.each([
    ['get pods -A', true], ['-n prod get pods --watch', true], ['logs api-1 --since 1h --tail 50', true], ['get pods --sort-by .metadata.name', true], ['version', true], ['api-resources', true], ['rollout status deployment/api', true],
    ['rollout restart deployment/api', false], ['delete pod x', false], ['exec api-1 -- get', false], ['config view', false], ['-n get delete pod x', false],
  ])('knows kubectl %s: %s', (text, reads) => {
    expect(onlyReads('kubectl', line(text), kubectlProfile)).toBe(reads);
  });

  it('wants to know each flag of a program that has no profile', () => {
    expect(onlyReads('git', ['log'])).toBe(true);
    expect(onlyReads('git', ['log', '--output=notes.txt'])).toBe(false);
    expect(onlyReads('vault', ['kv', 'get', 'secret/x'])).toBe(true);
    expect(onlyReads('jq', ['.a', 'file.json'])).toBe(false);
    expect(onlyReads('constructor', ['get'])).toBe(false);
  });

  it('follows the flags that a tool describes itself', () => {
    expect(onlyReads('gh', line('--context get issue list'), ghProfile)).toBe(false);
    expect(onlyReads('gh', line('--context get issue list'), ghProfile, { value_flags: ['--context'] })).toBe(true);
  });
});
