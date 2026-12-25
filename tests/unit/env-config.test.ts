import { describe, it, expect } from 'vitest';
import { given } from '../../src/common/env.js';
import { approvalTtlMsFromEnv, grantNamespacesFromEnv, grantsEnabledFromEnv } from '../../src/env-config.js';

describe('env to config mapping', () => {
  it('given: an empty value counts as not set, and the line break at the end goes', () => {
    expect([undefined, '', '\n', '\r\n'].map(given)).toEqual([undefined, undefined, undefined, undefined]);
    expect(given('value\n')).toBe('value');
    expect(given(' two\nlines \r\n')).toBe(' two\nlines ');
  });

  it('APPROVAL_TTL_SEC: whole seconds become ms, everything else defers to config', () => {
    expect(approvalTtlMsFromEnv({ APPROVAL_TTL_SEC: '30' })).toBe(30_000);
    expect(approvalTtlMsFromEnv({ APPROVAL_TTL_SEC: ' 30\n' })).toBe(30_000);
    for (const raw of [undefined, '', '0', '-5', 'abc', '10m', '1.5', '9'.repeat(20)]) {
      expect(approvalTtlMsFromEnv({ APPROVAL_TTL_SEC: raw })).toBeUndefined();
    }
  });

  it('SPLICEDOCK_GRANTS is on only for exactly "1"', () => {
    expect(grantsEnabledFromEnv({ SPLICEDOCK_GRANTS: '1' })).toBe(true);
    expect(grantsEnabledFromEnv({ SPLICEDOCK_GRANTS: 'true' })).toBe(false);
    expect(grantsEnabledFromEnv({})).toBe(false);
  });

  it('SPLICEDOCK_GRANT_NAMESPACES: trims, drops empties and invalid names, de-duplicates, defaults to none', () => {
    expect(grantNamespacesFromEnv({})).toEqual([]);
    expect(grantNamespacesFromEnv({ SPLICEDOCK_GRANT_NAMESPACES: '' })).toEqual([]);
    expect(grantNamespacesFromEnv({ SPLICEDOCK_GRANT_NAMESPACES: ' batch , ,ci-jobs,batch,' })).toEqual(['batch', 'ci-jobs']);
    expect(grantNamespacesFromEnv({ SPLICEDOCK_GRANT_NAMESPACES: 'Batch,-bad,bad-,a_b,*,a.b,ok1,default/x' })).toEqual(['ok1']);
    expect(grantNamespacesFromEnv({ SPLICEDOCK_GRANT_NAMESPACES: 'x' })).toEqual(['x']);
  });
});
