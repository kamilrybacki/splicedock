import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { toolAccessPolicySchema, toolSchema, type ToolAccessPolicy, type ToolConfig } from '../../../src/config/schema.js';
import { registerPolicyRoutes } from '../../../src/services/admin/adapters/fastify/routes/policies.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { createAccessPolicyValidator } from '../../../src/services/policy/access.js';
import { PolicyStore } from '../../../src/services/policy/base.js';
import { builtinCliProfiles } from '../../helpers/cli-profiles.js';

const cliTool = (name: string, command: string): ToolConfig => toolSchema.parse({
  type: 'cli_passthrough', name, description: 'cli tool for tests', command,
});
const httpTool: ToolConfig = toolSchema.parse({
  type: 'http', name: 'get_user', namespace: 'myapi', description: 'Get a user',
  method: 'GET', url: 'https://api.example.com/users/{id}',
  params: [{ name: 'id', in: 'path', required: true }], auth: { type: 'none' },
});
const TOOLS: ToolConfig[] = [cliTool('echoer', 'echo'), cliTool('ktl', 'kubectl'), cliTool('ghcli', 'gh'), httpTool];
const lookup = (name: string): ToolConfig | undefined => TOOLS.find(t => t.name === name);

const access = (raw: object): ToolAccessPolicy => toolAccessPolicySchema.parse(raw);

interface View {
  tool: string;
  profile: string | null;
  override: ToolAccessPolicy | null;
  profile_override: ToolAccessPolicy | null;
  effective: ToolAccessPolicy | undefined;
  file_policy: ToolAccessPolicy | undefined;
  profile_overrides: string[];
}
interface ErrBody { error: { code: string; message: string } }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
function dataOf<T>(res: { json(): unknown }): T {
  const body = res.json();
  if (!isRecord(body) || !('data' in body)) throw new Error('response has no data envelope');
  return body['data'] as T;
}
function errOf(res: { json(): unknown }): ErrBody['error'] {
  const body = res.json();
  if (!isRecord(body) || !isRecord(body['error'])) throw new Error('response has no error envelope');
  const { code, message } = body['error'];
  return { code: String(code), message: String(message) };
}

describe('admin policy routes', () => {
  let app: FastifyInstance;
  let store: SplicedockStore;
  let policies: PolicyStore;
  let filePolicies: Record<string, ToolAccessPolicy | undefined>;

  beforeEach(async () => {
    filePolicies = {};
    store = await SplicedockStore.open(':memory:');
    policies = new PolicyStore(
      store,
      (tool) => filePolicies[tool],
      createAccessPolicyValidator(lookup, builtinCliProfiles),
    );
    app = Fastify({ logger: false });
    registerPolicyRoutes(
      app,
      { list: () => TOOLS, get: lookup },
      policies,
      builtinCliProfiles,
      () => ['ops', 'dev'],
    );
    await app.ready();
  });
  afterEach(async () => { await app.close(); await store.close(); });

  const put = (name: string, payload?: unknown, qs = '') =>
    app.inject({ method: 'PUT', url: `/api/v1/policies/${name}${qs}`, ...(payload === undefined ? {} : { payload: payload as object }) });
  const dry = (name: string, payload?: unknown, qs = '') =>
    app.inject({ method: 'POST', url: `/api/v1/policies/${name}/dry-run${qs}`, ...(payload === undefined ? {} : { payload: payload as object }) });

  describe('GET /api/v1/policies', () => {
    it('lists a view for every tool, including tools without any policy', async () => {
      filePolicies['echoer'] = { cli: { max_args: 256, audit: false, deny_subcommands: ['rm'] } };
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies' });
      expect(res.statusCode).toBe(200);
      const views = dataOf<View[]>(res);
      expect(views.map(v => v.tool)).toEqual(['echoer', 'ktl', 'ghcli', 'get_user']);
      expect(views[0]?.file_policy?.cli?.deny_subcommands).toEqual(['rm']);
      expect(views[1]?.effective).toBeUndefined();
      expect(views.every(v => v.profile === null)).toBe(true);
    });

    it('treats an empty ?profile= as all profiles', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies?profile=' });
      expect(res.statusCode).toBe(200);
      expect(dataOf<View[]>(res).every(v => v.profile === null)).toBe(true);
    });

    it('scopes every view to a known profile', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies?profile=ops' });
      expect(res.statusCode).toBe(200);
      expect(dataOf<View[]>(res).every(v => v.profile === 'ops')).toBe(true);
    });

    it('404s on an unknown profile', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies?profile=ghost' });
      expect(res.statusCode).toBe(404);
      expect(errOf(res)).toEqual({ code: 'unknown_profile', message: "profile 'ghost' not found" });
    });
  });

  describe('GET /api/v1/policies/:name', () => {
    it('returns the view of one tool with its override and effective policy', async () => {
      await policies.setOverride('echoer', { require_strong: true });
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies/echoer' });
      expect(res.statusCode).toBe(200);
      const view = dataOf<View>(res);
      expect(view.tool).toBe('echoer');
      expect(view.override).toEqual({ require_strong: true });
      expect(view.effective).toEqual({ require_strong: true });
    });

    it('shows the profile override for a scoped read', async () => {
      await policies.setOverride('echoer', { require_strong: true });
      await policies.setProfileOverride('echoer', 'ops', { require_strong: false });
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies/echoer?profile=ops' });
      const view = dataOf<View>(res);
      expect(view.profile).toBe('ops');
      expect(view.profile_override).toEqual({ require_strong: false });
      expect(view.effective).toEqual({ require_strong: false });
      expect(view.profile_overrides).toEqual(['ops']);
    });

    it('404s on an unknown tool', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies/nope' });
      expect(res.statusCode).toBe(404);
      expect(errOf(res)).toEqual({ code: 'not_found', message: "tool 'nope' not found" });
    });

    it('404s on an unknown profile for a known tool', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/policies/echoer?profile=ghost' });
      expect(res.statusCode).toBe(404);
      expect(errOf(res).code).toBe('unknown_profile');
    });
  });

  describe('PUT /api/v1/policies/:name', () => {
    it('stores an all-profiles override and returns the new view', async () => {
      const policy = { cli: { deny_subcommands: ['rm'] } };
      const res = await put('echoer', { policy });
      expect(res.statusCode).toBe(200);
      const view = dataOf<View>(res);
      expect(view.override?.cli?.deny_subcommands).toEqual(['rm']);
      expect((await store.getPolicyOverride('echoer'))?.cli?.deny_subcommands).toEqual(['rm']);
    });

    it('saves the override when the caller sends no updated_by', async () => {
      const spy = vi.spyOn(policies, 'setOverride');
      const res = await put('echoer', { policy: { require_strong: false } });
      expect(res.statusCode).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('echoer', { require_strong: false }, null);
    });

    it('records the authenticated admin as author and ignores a body updated_by', async () => {
      const authed = Fastify({ logger: false });
      authed.addHook('onRequest', async (req) => { req.adminIdentity = 'alice'; });
      registerPolicyRoutes(authed, { list: () => TOOLS, get: lookup }, policies, builtinCliProfiles, () => ['ops', 'dev']);
      await authed.ready();
      try {
        const spy = vi.spyOn(policies, 'setOverride');
        const res = await authed.inject({
          method: 'PUT',
          url: '/api/v1/policies/echoer',
          payload: { policy: { require_strong: false }, updated_by: 'mallory' },
        });
        expect(res.statusCode).toBe(200);
        expect(spy).toHaveBeenCalledWith('echoer', { require_strong: false }, 'alice');
      } finally {
        await authed.close();
      }
    });

    it('writes a profile-scoped override without touching the all-profiles one', async () => {
      const res = await put('echoer', { policy: { require_strong: true } }, '?profile=ops');
      expect(res.statusCode).toBe(200);
      const view = dataOf<View>(res);
      expect(view.profile).toBe('ops');
      expect(view.profile_override).toEqual({ require_strong: true });
      expect(view.override).toBeNull();
      expect(await store.getPolicyOverride('echoer')).toBeNull();
      expect(await store.getProfilePolicyOverride('echoer', 'ops')).toEqual({ require_strong: true });
    });

    it('404s on an unknown tool and stores nothing', async () => {
      const res = await put('nope', { policy: { require_strong: true } });
      expect(res.statusCode).toBe(404);
      expect(errOf(res).code).toBe('not_found');
      expect(await store.getPolicyOverride('nope')).toBeNull();
    });

    it('404s on an unknown profile and stores nothing', async () => {
      const res = await put('echoer', { policy: { require_strong: true } }, '?profile=ghost');
      expect(res.statusCode).toBe(404);
      expect(errOf(res).code).toBe('unknown_profile');
      expect(await store.getPolicyOverride('echoer')).toBeNull();
    });

    it.each([
      ['no body at all', undefined],
      ['an empty object', {}],
      ['a non-object policy', { policy: 'allow-everything' }],
      ['an unknown key (strict schema)', { policy: { require_strong: true, bogus: 1 } }],
      ['a wrongly typed field', { policy: { require_strong: 'yes' } }],
      ['a cli section with a wrongly typed list', { policy: { cli: { deny_subcommands: 'rm' } } }],
    ])('400 invalid_policy on %s', async (_label, body) => {
      const res = await put('echoer', body);
      expect(res.statusCode).toBe(400);
      expect(errOf(res).code).toBe('invalid_policy');
      expect(await store.getPolicyOverride('echoer')).toBeNull();
    });

    it('400s when cli rules target a non-cli_passthrough tool', async () => {
      const res = await put('get_user', { policy: { cli: { deny_subcommands: ['x'] } } });
      expect(res.statusCode).toBe(400);
      expect(errOf(res)).toEqual({
        code: 'invalid_policy',
        message: "'cli' rules apply to cli_passthrough tools only (this one is http)",
      });
      expect(await store.getPolicyOverride('get_user')).toBeNull();
    });

    it('400s when allow and deny subcommands are combined (compile error)', async () => {
      const res = await put('echoer', { policy: { cli: { allow_subcommands: ['a'], deny_subcommands: ['b'] } } });
      expect(res.statusCode).toBe(400);
      expect(errOf(res).message).toMatch(/^cli: policy: cannot set both allow_subcommands and deny_subcommands/);
      expect(await store.getPolicyOverride('echoer')).toBeNull();
    });

    it('400s on a malformed regex in a profile-scoped write and stores nothing', async () => {
      const res = await put('echoer', { policy: { cli: { deny_args_regex: ['[broken'] } } }, '?profile=dev');
      expect(res.statusCode).toBe(400);
      expect(errOf(res).code).toBe('invalid_policy');
      expect(await store.getProfilePolicyOverride('echoer', 'dev')).toBeNull();
    });

    it('400s on an args rule with a tool glob outside mcp_proxy tools', async () => {
      const res = await put('echoer', {
        policy: { args: { rules: [{ tool: 'x__*', when: { path: 'a', equals: 1 }, action: 'deny' }] } },
      });
      expect(res.statusCode).toBe(400);
      expect(errOf(res).message).toContain('a tool glob applies to mcp_proxy tools only');
    });

    it('rethrows an unexpected store failure as a 500 instead of masking it as a bad policy', async () => {
      vi.spyOn(policies, 'setOverride').mockRejectedValueOnce(new Error('disk full'));
      const res = await put('echoer', { policy: { require_strong: true } });
      expect(res.statusCode).toBe(500);
    });

    it('rethrows an unexpected failure on the profile-scoped write too', async () => {
      vi.spyOn(policies, 'setProfileOverride').mockRejectedValueOnce(new Error('disk full'));
      const res = await put('echoer', { policy: { require_strong: true } }, '?profile=ops');
      expect(res.statusCode).toBe(500);
    });
  });

  describe('DELETE /api/v1/policies/:name', () => {
    const del = (name: string, qs = '') => app.inject({ method: 'DELETE', url: `/api/v1/policies/${name}${qs}` });

    it('clears an existing override and reports cleared=true with the fresh view', async () => {
      await policies.setOverride('echoer', { require_strong: true });
      const res = await del('echoer');
      expect(res.statusCode).toBe(200);
      const body = dataOf<View & { cleared: boolean }>(res);
      expect(body.cleared).toBe(true);
      expect(body.override).toBeNull();
      expect(await store.getPolicyOverride('echoer')).toBeNull();
    });

    it('reports cleared=false when there was nothing to clear', async () => {
      const res = await del('echoer');
      expect(res.statusCode).toBe(200);
      expect(dataOf<{ cleared: boolean }>(res).cleared).toBe(false);
    });

    it('clears only the profile override when scoped', async () => {
      await policies.setOverride('echoer', { require_strong: true });
      await policies.setProfileOverride('echoer', 'ops', { require_strong: false });
      const res = await del('echoer', '?profile=ops');
      const body = dataOf<View & { cleared: boolean }>(res);
      expect(body.cleared).toBe(true);
      expect(body.profile_override).toBeNull();
      expect(body.override).toEqual({ require_strong: true });
      expect(await store.getPolicyOverride('echoer')).toEqual({ require_strong: true });
    });

    it('reports cleared=false for a scoped delete with no profile override', async () => {
      await policies.setOverride('echoer', { require_strong: true });
      const res = await del('echoer', '?profile=ops');
      expect(dataOf<{ cleared: boolean }>(res).cleared).toBe(false);
      expect(await store.getPolicyOverride('echoer')).toEqual({ require_strong: true });
    });

    it('404s on an unknown tool and on an unknown profile', async () => {
      expect((await del('nope')).statusCode).toBe(404);
      const res = await del('echoer', '?profile=ghost');
      expect(res.statusCode).toBe(404);
      expect(errOf(res).code).toBe('unknown_profile');
    });
  });

  describe('POST /api/v1/policies/:name/dry-run', () => {
    it('allows an argv when the tool has no policy', async () => {
      const res = await dry('echoer', { argv: ['anything', 'goes'] });
      expect(res.statusCode).toBe(200);
      expect(dataOf<{ ok: boolean }>(res).ok).toBe(true);
    });

    it('evaluates against the stored override', async () => {
      await policies.setOverride('echoer', access({ cli: { deny_subcommands: ['rm'] } }));
      const denied = dataOf<{ ok: boolean; rule?: string; matched?: string }>(await dry('echoer', { argv: ['rm', '-rf'] }));
      expect(denied.ok).toBe(false);
      expect(denied.rule).toBe('deny_subcommands');
      expect(denied.matched).toBe('rm');
      expect(dataOf<{ ok: boolean }>(await dry('echoer', { argv: ['ls'] })).ok).toBe(true);
    });

    it('uses the profile-scoped effective policy for ?profile=', async () => {
      await policies.setProfileOverride('echoer', 'ops', access({ cli: { deny_subcommands: ['ls'] } }));
      expect(dataOf<{ ok: boolean }>(await dry('echoer', { argv: ['ls'] }, '?profile=ops')).ok).toBe(false);
      expect(dataOf<{ ok: boolean }>(await dry('echoer', { argv: ['ls'] }, '?profile=dev')).ok).toBe(true);
      expect(dataOf<{ ok: boolean }>(await dry('echoer', { argv: ['ls'] })).ok).toBe(true);
    });

    it('evaluates an inline bare cli policy without persisting it', async () => {
      const res = await dry('echoer', { argv: ['rm'], policy: { deny_subcommands: ['rm'] } });
      expect(res.statusCode).toBe(200);
      expect(dataOf<{ ok: boolean; rule?: string }>(res)).toMatchObject({ ok: false, rule: 'deny_subcommands' });
      expect(await store.getPolicyOverride('echoer')).toBeNull();
    });

    it('evaluates the cli rules of an inline full access policy', async () => {
      const res = await dry('echoer', { argv: ['push'], policy: { cli: { allow_subcommands: ['pull'] }, require_strong: true } });
      expect(dataOf<{ ok: boolean; rule?: string }>(res)).toMatchObject({ ok: false, rule: 'allow_subcommands' });
      const ok = await dry('echoer', { argv: ['pull'], policy: { cli: { allow_subcommands: ['pull'] } } });
      expect(dataOf<{ ok: boolean }>(ok).ok).toBe(true);
    });

    it('lets an inline policy without a cli section allow everything, ignoring the stored override', async () => {
      await policies.setOverride('echoer', access({ cli: { deny_subcommands: ['rm'] } }));
      const res = await dry('echoer', { argv: ['rm'], policy: { require_strong: true } });
      expect(dataOf<{ ok: boolean }>(res).ok).toBe(true);
    });

    it('rules honour the tool profile (kubectl value flags do not hide the subcommand)', async () => {
      await policies.setOverride('ktl', access({ cli: { deny_subcommands: ['delete'] } }));
      const res = await dry('ktl', { argv: ['-n', 'prod', 'delete', 'pod', 'x'] });
      expect(dataOf<{ ok: boolean; rule?: string }>(res)).toMatchObject({ ok: false, rule: 'deny_subcommands' });
    });

    it('404s on an unknown tool and on a tool that is not cli_passthrough', async () => {
      const missing = await dry('nope', { argv: [] });
      expect(missing.statusCode).toBe(404);
      expect(errOf(missing)).toEqual({ code: 'not_found', message: "cli_passthrough 'nope' not found" });
      const http = await dry('get_user', { argv: [] });
      expect(http.statusCode).toBe(404);
      expect(errOf(http).message).toBe("cli_passthrough 'get_user' not found");
    });

    it('404s on an unknown profile', async () => {
      const res = await dry('echoer', { argv: [] }, '?profile=ghost');
      expect(res.statusCode).toBe(404);
      expect(errOf(res).code).toBe('unknown_profile');
    });

    it.each([
      ['no body', undefined],
      ['a missing argv', {}],
      ['a string argv', { argv: 'ls -la' }],
      ['an argv with a non-string element', { argv: ['ls', 1] }],
      ['a null element', { argv: [null] }],
    ])('400 invalid_argv on %s', async (_label, body) => {
      const res = await dry('echoer', body);
      expect(res.statusCode).toBe(400);
      expect(errOf(res)).toEqual({ code: 'invalid_argv', message: "'argv' must be string[]" });
    });

    it('400 invalid_policy when the inline policy fits neither schema', async () => {
      const res = await dry('echoer', { argv: ['ls'], policy: { deny_subcommands: 'rm' } });
      expect(res.statusCode).toBe(400);
      expect(errOf(res).code).toBe('invalid_policy');
    });

    it('400 invalid_policy when the inline policy does not compile', async () => {
      const res = await dry('echoer', { argv: ['ls'], policy: { allow_subcommands: ['a'], deny_subcommands: ['b'] } });
      expect(res.statusCode).toBe(400);
      expect(errOf(res).message).toMatch(/cannot set both allow_subcommands and deny_subcommands/);
    });

    it.each([
      ['a rule with a tool glob', { args: { rules: [{ tool: 'echoer__*', when: { path: 'args', exists: true }, action: 'deny' }] } }, 'a tool glob applies to mcp_proxy tools only'],
      ['an args rule that does not compile', { args: { rules: [{ when: { path: 'args[0]', regex: '(' }, action: 'deny' }] } }, 'regex'],
      ['cli rules that do not compile', { cli: { allow_subcommands: ['a'], deny_subcommands: ['b'] } }, 'cli: '],
    ])('refuses an unsaved policy like a save does: %s', async (_label, policy, reason) => {
      const preview = await dry('echoer', { argv: ['ls'], policy });
      const save = await put('echoer', { policy });
      expect(preview.statusCode).toBe(400);
      expect(errOf(preview).message).toContain(reason);
      expect({ status: save.statusCode, error: errOf(save) }).toEqual({ status: preview.statusCode, error: errOf(preview) });
    });

    it('matches the tool glob of a rule in force against the name that agents call', async () => {
      const rules = (tool: string) => access({ args: { rules: [{ name: 'run', tool, when: { path: 'args', exists: true }, action: 'deny' }] } });
      filePolicies['echoer'] = rules('echoer__run');
      expect(dataOf(await dry('echoer', { argv: ['ls'] }))).toMatchObject({ decision: 'deny', rule: 'args_policy.run' });
      filePolicies['echoer'] = rules('other__*');
      expect(dataOf(await dry('echoer', { argv: ['ls'] }))).toEqual({ ok: true, decision: 'allow' });
    });

    it('400 invalid_policy when a file policy that is already in force does not compile', async () => {
      filePolicies['echoer'] = { cli: { max_args: 256, audit: false, allow_subcommands: ['a'], deny_subcommands: ['b'] } };
      const res = await dry('echoer', { argv: ['ls'] });
      expect(res.statusCode).toBe(400);
      expect(errOf(res).code).toBe('invalid_policy');
    });

    it('tells a call that waits for a person from a denied one', async () => {
      const policy = { deny_subcommands: ['rm'], approval_subcommands: ['deploy'], approval_subcommand_paths: [['release', 'cut']] };
      const decide = async (argv: string[]) => dataOf<{ ok: boolean; decision: string; rule?: string; message?: string }>(await dry('echoer', { argv, policy }));
      expect(await decide(['ls'])).toEqual({ ok: true, decision: 'allow' });
      expect(await decide(['rm'])).toMatchObject({ ok: false, decision: 'deny', rule: 'deny_subcommands' });
      expect(await decide(['deploy', 'x'])).toEqual({
        ok: false, decision: 'approval', rule: 'approval_subcommands', matched: 'deploy', message: "'deploy' waits for a person's approval",
      });
      expect(await decide(['release', 'cut', 'v1'])).toMatchObject({ decision: 'approval', matched: 'release cut' });
    });

    it('applies the args rules of the policy, and the stricter answer wins', async () => {
      const args = (action: string) => ({ rules: [{ name: 'prod', when: { path: 'args[1]', equals: 'prod' }, action }] });
      const decide = async (argv: string[], policy: unknown) =>
        dataOf<{ decision: string; rule?: string }>(await dry('echoer', { argv, policy }));
      expect(await decide(['deploy', 'prod'], { args: args('deny') })).toMatchObject({ decision: 'deny', rule: 'args_policy.prod' });
      expect(await decide(['deploy', 'prod'], { args: args('approval') })).toMatchObject({ decision: 'approval', rule: 'args_policy.prod' });
      expect(await decide(['deploy', 'dev'], { args: args('deny') })).toEqual({ ok: true, decision: 'allow' });
      const both = { cli: { deny_subcommands: ['deploy'] }, args: args('approval') };
      expect(await decide(['deploy', 'prod'], both)).toMatchObject({ decision: 'deny', rule: 'deny_subcommands' });
    });

    it.each([
      ['a credential print', ['auth', 'token'], 'deny', 'credential_print'],
      ['a brokered command', ['api', 'user'], 'deny', 'broker_required'],
      ['repo delete without an approval rule', ['repo', 'delete', 'x'], 'deny', 'hard_deny'],
      ['an ordinary command', ['pr', 'list'], 'allow', undefined],
    ])('gives the same answer as a real gh call for %s', async (_label, argv, decision, rule) => {
      const answer = dataOf<{ decision: string; rule?: string }>(await dry('ghcli', { argv, policy: { cli: {} } }));
      expect(answer.decision).toBe(decision);
      expect(answer.rule).toBe(rule);
    });

    it('lets an approval rule cover repo delete', async () => {
      const policy = { cli: { approval_subcommand_paths: [['repo', 'delete']] } };
      expect(dataOf<{ decision: string }>(await dry('ghcli', { argv: ['repo', 'delete', 'x'], policy })).decision).toBe('approval');
    });
  });

  describe('default profile list', () => {
    it('rejects every ?profile= when no profile names are provided', async () => {
      const bare = Fastify({ logger: false });
      registerPolicyRoutes(bare, { list: () => TOOLS, get: lookup }, policies, builtinCliProfiles);
      await bare.ready();
      const res = await bare.inject({ method: 'GET', url: '/api/v1/policies/echoer?profile=ops' });
      expect(res.statusCode).toBe(404);
      expect((await bare.inject({ method: 'GET', url: '/api/v1/policies/echoer' })).statusCode).toBe(200);
      await bare.close();
    });
  });
});
