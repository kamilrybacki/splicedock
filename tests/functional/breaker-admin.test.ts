import {it,expect,vi} from 'vitest';
import {createAdminServer} from '../../src/services/admin/adapters/fastify/server.js';
import {builtinCliProfiles} from '../helpers/cli-profiles.js';
import {splicedockConfigSchema} from '../../src/config/schema.js';
import {SplicedockStore} from '../../src/services/database/adapters/store.js';
import {ToolRegistry} from '../../src/services/tools/registry.js';
import {ProfileRegistry} from '../../src/services/profiles/registry.js';
import {ToolService} from '../../src/services/tools/base.js';
import {ProfileService} from '../../src/services/profiles/base.js';
import {PolicyStore} from '../../src/services/policy/base.js';
import {AuditBuffer} from '../../src/services/audit/base.js';
import {ToolMetrics} from '../../src/services/metrics/base.js';
import {CircuitBreaker} from '../../src/services/policy/breaker/index.js';
it('breaker controls require trusted admin authentication',async()=>{
 const c=splicedockConfigSchema.parse({});const store=await SplicedockStore.open(':memory:');
 const tools=new ToolRegistry(),profiles=new ProfileRegistry();
 const breaker=await CircuitBreaker.create(store.consentDatabase(),c.server.breaker);await breaker.record(undefined,true);
 const env=c.server.admin_token_env,previous=process.env[env];process.env[env]='local-test-admin';
 const server=await createAdminServer(tools,profiles,new ToolService(tools),new ProfileService(profiles,tools),new Map(),c,undefined,{store,breaker,policyStore:new PolicyStore(store,()=>undefined),auditBuffer:new AuditBuffer(),toolMetrics:new ToolMetrics(store),cliProfiles:builtinCliProfiles});
 try{
 for(const [method,url] of [['GET','/api/v1/breaker'],['POST','/api/v1/breaker/global/reset']] as const){
 expect((await server.inject({method,url})).statusCode).toBe(401);
 expect((await server.inject({method,url,headers:{authorization:'Bearer invalid'}})).statusCode).toBe(401);
 expect((await server.inject({method,url,headers:{authorization:'Bearer local-test-admin'}})).statusCode).toBe(200);
 }
 expect((await store.consentDatabase().prepare('SELECT actor FROM breaker_audit ORDER BY id DESC LIMIT 1').get() as {actor:string}).actor).toBe('admin');
 }finally{await server.close();await store.close();if(previous===undefined)delete process.env[env];else process.env[env]=previous;}
});

it('offers the policy of a CLI whose name an MCP server has as well', async () => {
  vi.stubEnv('SPLICEDOCK_ADMIN_TOKEN', 'local-test-admin');
  const config = splicedockConfigSchema.parse({
    server: { cli_whitelist: ['gh'] },
    tools: [{ type: 'cli_passthrough', name: 'gh', description: 'GitHub', command: 'gh' }, { type: 'mcp_proxy', name: 'gh', service_dns: 'gh.svc', port: 8000 }],
  });
  const [cli, server] = config.tools;
  const tools = new ToolRegistry();
  for (const id of ['gh__help', 'gh__run']) tools.addFileTool({ id, driver: 'cli_passthrough', source: 'file', config: cli!, mcpDef: { name: id, inputSchema: { type: 'object' } } });
  tools.replaceToolsForUpstream(server!, [{ name: 'gh__search', inputSchema: { type: 'object' } }]);
  const store = await SplicedockStore.open(':memory:');
  const profiles = new ProfileRegistry();
  const admin = await createAdminServer(tools, profiles, new ToolService(tools), new ProfileService(profiles, tools), new Map(), config, undefined, {
    store, policyStore: new PolicyStore(store, () => undefined), auditBuffer: new AuditBuffer(), toolMetrics: new ToolMetrics(store), cliProfiles: builtinCliProfiles,
  });
  try {
    const headers = { authorization: 'Bearer local-test-admin' };
    const tried = await admin.inject({ method: 'POST', url: '/api/v1/policies/gh/dry-run', headers, payload: { argv: ['pr', 'list'], policy: { cli: { deny_subcommands: ['pr'] } } } });
    expect([tried.statusCode, tried.json().data?.decision]).toEqual([200, 'deny']);
    const all = (await admin.inject({ method: 'GET', url: '/api/v1/policies', headers })).json().data;
    expect(all.map(({ tool }: { tool: string }) => tool)).toEqual(['gh']);
  } finally {
    await admin.close();
    await store.close();
    vi.unstubAllEnvs();
  }
});
