import { describe, expect, it } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { envWarnings } from '../../src/env-check.js';

const { publicKey, privateKey } = generateVAPIDKeys();
const PUSH = { SPLICEDOCK_VAPID_PUBLIC_KEY: publicKey, SPLICEDOCK_VAPID_PRIVATE_KEY: privateKey, SPLICEDOCK_VAPID_SUBJECT: 'https://example.com' };
const JUDGE = { SPLICEDOCK_SKILLS_JUDGE_BASE_URL: 'https://example.com/v1', SPLICEDOCK_SKILLS_JUDGE_MODEL: 'small' };
const PREFLIGHT = {
  SPLICEDOCK_CODE_MODE_PREFLIGHT: 'observe', SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES: 'demo', SPLICEDOCK_CODE_MODE_MOCK_URL: 'http://127.0.0.1:1/mock',
};

describe('envWarnings', () => {
  it('has nothing to say about usable, empty and missing values', () => {
    expect(envWarnings({})).toEqual([]);
    expect(envWarnings({
      ...PUSH, ...JUDGE, ...PREFLIGHT, SPLICEDOCK_LOG_LEVEL: ' Warn ', SPLICEDOCK_LOG_FORMAT: 'pretty', APPROVAL_TTL_SEC: '300',
      SPLICEDOCK_DRAIN_TIMEOUT_MS: '8000', SPLICEDOCK_GRANTS: '1', VAULT_ADDR: 'https://vault.example.com:8200', SPLICEDOCK_URLHAUS_AUTH_KEY: 'abcdef', SPLICEDOCK_SOURCE_SECRET_MY_LIST: 'abcdef\n', SPLICEDOCK_DOCKWATCH_STARTER_PACK: 'threatcafe, certpl-domains',
    })).toEqual([]);
    const off = { SPLICEDOCK_GRANTS: 'false', SPLICEDOCK_DOCKWATCH_STARTER_PACK: 'off', SPLICEDOCK_CODE_MODE_PREFLIGHT: 'off' };
    expect(envWarnings(off)).toEqual([]);
    const names = Object.keys({ ...PUSH, ...JUDGE, ...PREFLIGHT, ...off, SPLICEDOCK_LOG_LEVEL: 1, SPLICEDOCK_LOG_FORMAT: 1, APPROVAL_TTL_SEC: 1, SPLICEDOCK_DRAIN_TIMEOUT_MS: 1 });
    expect(envWarnings(Object.fromEntries(names.map(name => [name, ''])))).toEqual([]);
  });

  it.each([
    [{ SPLICEDOCK_LOG_LEVEL: 'verbose' }, 'SPLICEDOCK_LOG_LEVEL is not debug, info, warn or error; observability.logging.level applies'],
    [{ SPLICEDOCK_LOG_FORMAT: 'xml' }, 'SPLICEDOCK_LOG_FORMAT is not json or pretty; observability.logging.format applies'],
    [{ APPROVAL_TTL_SEC: '10m' }, 'APPROVAL_TTL_SEC is not a whole number of seconds above 0; server.consent.approval_ttl_seconds applies'],
    [{ SPLICEDOCK_DRAIN_TIMEOUT_MS: '30s' }, 'SPLICEDOCK_DRAIN_TIMEOUT_MS is not a number of milliseconds; 25000 applies'],
    [{ VAULT_ADDR: 'vault:8200' }, 'VAULT_ADDR is not an http:// or https:// address; the gateway cannot read vault: references'],
    [{ SPLICEDOCK_URLHAUS_AUTH_KEY: 'two words' }, 'SPLICEDOCK_URLHAUS_AUTH_KEY cannot be a key; the gateway does not fetch the URLhaus feed'],
    [{ SPLICEDOCK_SOURCE_SECRET_MY_LIST: 'a b' }, 'SPLICEDOCK_SOURCE_SECRET_MY_LIST cannot be a key; the gateway does not fetch its threat source'],
    [{ SPLICEDOCK_GRANTS: 'true' }, 'SPLICEDOCK_GRANTS turns learned grants on only with the value 1; they stay off'],
    [{ SPLICEDOCK_DOCKWATCH_STARTER_PACK: 'threatcafe,other' }, 'SPLICEDOCK_DOCKWATCH_STARTER_PACK knows only true, certpl-domains and threatcafe; other names are ignored'],
    [{ SPLICEDOCK_VAPID_PUBLIC_KEY: publicKey }, 'Phone notifications do not work: set SPLICEDOCK_VAPID_PRIVATE_KEY and SPLICEDOCK_VAPID_SUBJECT as well'],
    [{ ...PUSH, SPLICEDOCK_VAPID_SUBJECT: 'example.com' }, 'Phone notifications do not work: SPLICEDOCK_VAPID_SUBJECT is not an https:// address'],
    [{ ...PUSH, SPLICEDOCK_VAPID_PRIVATE_KEY: 'abcd' }, 'Phone notifications do not work: Vapid private key should be 32 bytes long when decoded.'],
    [{ SPLICEDOCK_SKILLS_JUDGE_BASE_URL: 'https://example.com/v1' }, 'SPLICEDOCK_SKILLS_JUDGE: _MODEL is required; the connection from the admin UI applies'],
    [{ ...JUDGE, SPLICEDOCK_SKILLS_JUDGE_TIMEOUT_MS: '15s' }, 'SPLICEDOCK_SKILLS_JUDGE: _TIMEOUT_MS must be a positive integer; the connection from the admin UI applies'],
    [{ ...PREFLIGHT, SPLICEDOCK_CODE_MODE_PREFLIGHT: 'on' }, 'SPLICEDOCK_CODE_MODE_PREFLIGHT is not off, observe or enforce; the gateway refuses the scripts of its profiles'],
    [{ ...PREFLIGHT, SPLICEDOCK_CODE_MODE_MOCK_URL: '' }, 'SPLICEDOCK_CODE_MODE_PREFLIGHT needs SPLICEDOCK_CODE_MODE_MOCK_URL; the gateway refuses the scripts of its profiles'],
    [{ ...PREFLIGHT, SPLICEDOCK_CODE_MODE_REVIEW_URL: 'https://example.com/review' }, 'SPLICEDOCK_CODE_MODE_REVIEW_URL is not an address on http://127.0.0.1 or http://[::1]; the gateway refuses the scripts of its profiles'],
    [{ ...PREFLIGHT, SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES: '' }, 'SPLICEDOCK_CODE_MODE_PREFLIGHT has no effect without SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES'],
  ])('names what it cannot use: %j', (env, warning) => {
    expect(envWarnings(env)).toEqual([warning]);
  });

  it('leaves a key for the model alone: the admin UI can hold the rest of the connection', () => {
    expect(envWarnings({ SPLICEDOCK_SKILLS_JUDGE_API_KEY: 'x' })).toEqual([]);
  });
});
