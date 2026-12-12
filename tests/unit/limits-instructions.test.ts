import { describe, expect, it } from 'vitest';
import {
  composeInstructions,
  limitsInstructions,
  profileHasResultFiles,
} from '../../src/services/mcp/adapters/express/limits-instructions.js';

const resultFiles = { dir: '/workspace/splicedock-results', max_bytes: 1, max_total_bytes: 1 };

describe('profileHasResultFiles', () => {
  const configs = [
    { name: 'compool', result_files: resultFiles },
    { name: 'grafana' },
  ];

  it('is true when the profile holds a tool of a backend with result_files', () => {
    expect(profileHasResultFiles(configs, [{ name: 'compool__download_artifact' }])).toBe(true);
  });

  it('is false when the profile only holds tools of backends without result_files', () => {
    expect(profileHasResultFiles(configs, [{ name: 'grafana__query_prometheus' }])).toBe(false);
  });

  it('does not match a backend whose name merely starts with the same letters', () => {
    expect(profileHasResultFiles(configs, [{ name: 'compoolx__thing' }])).toBe(false);
  });

  it('is false without proxy configs', () => {
    expect(profileHasResultFiles(undefined, [{ name: 'compool__download_artifact' }])).toBe(false);
  });
});

describe('limitsInstructions', () => {
  it('returns undefined when the profile has nothing to warn about', () => {
    expect(limitsInstructions({ resultFiles: false })).toBeUndefined();
  });

  it('says result files are not readable through MCP resources and have no read tool yet', () => {
    const text = limitsInstructions({ resultFiles: true }) ?? '';
    expect(text).toContain('splicedock.result_file');
    expect(text).toMatch(/not .*MCP resources/i);
    expect(text).toMatch(/no tool .*read/i);
    expect(text).toContain('skill://');
  });

  it('stays short, because instructions are paid for in every session', () => {
    expect((limitsInstructions({ resultFiles: true }) ?? '').length).toBeLessThan(600);
  });

  it('has no line breaks, so it composes as one paragraph', () => {
    expect(limitsInstructions({ resultFiles: true })).not.toMatch(/\n/);
  });
});

describe('composeInstructions', () => {
  it('joins the present parts with a blank line and skips the absent ones', () => {
    expect(composeInstructions(['a', undefined, 'b'])).toBe('a\n\nb');
  });

  it('returns undefined when every part is absent', () => {
    expect(composeInstructions([undefined, undefined])).toBeUndefined();
  });
});
