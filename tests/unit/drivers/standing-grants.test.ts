import { builtinShapes } from '../../../src/builtin-backends.js';
import {it,expect,vi} from 'vitest';
import {SplicedockStore} from '../../../src/services/database/adapters/store.js';
import {ApprovalService} from '../../../src/services/approvals/base.js';
import { callCliPassthrough, configurePassthrough } from '../../../src/services/tools/adapters/cli/passthrough.js';
import {runWithCaller} from '../../../src/common/request/context.js';
import {createPrometheusMetrics} from '../../../src/services/metrics/adapters/prometheus/index.js';
import { builtinCliProfiles, cliPolicyHooks, useBuiltinCliProfiles } from '../../helpers/cli-profiles.js';
import { unusedBroker } from '../../helpers/broker.js';
import { cliPassthroughTool } from '../../helpers/config.js';

useBuiltinCliProfiles();
it('carries context through policy, learns after real spawns and emits grant metrics',async()=>{
  const store=await SplicedockStore.open(':memory:'),metrics=createPrometheusMetrics();
  const svc=new ApprovalService({store,grantsEnabled:true,grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes,onGrantUsed:(tool,verb)=>metrics.approvalGrantUsed.inc({tool,verb})});
  const cfg = cliPassthroughTool({name:'kubectl',description:'fixture',command:'echo',env:[],timeout_ms:5000,isolate_config:false});
  configurePassthrough({ cliProfiles: builtinCliProfiles, ...cliPolicyHooks({approval_subcommands:['delete'],audit:false}), approvalHookFactory: (tool,ctx)=>svc.makeHook(tool,ctx.cwd,undefined,ctx.requireStrong,ctx.approvalContext), approvalSettler: svc});
  const run=(name:string)=>runWithCaller({profile:'test',tokenId:'fixture',authenticated:true},()=>callCliPassthrough(cfg,'run',{args:['delete','job','job-'+name,'-n','batch'],approval_context:'clean up completed batch jobs',cwd:process.cwd()},['echo'], unusedBroker()));
  try {
    for(const name of ['one','two','seed']){expect((await run(name)).isError).toBe(true);const row=(await svc.list({status:'pending'}))[0];expect(row.approval_context).toBe('clean up completed batch jobs');await svc.approve(row.id,'operator');expect((await run(name)).isError).toBe(false);}
    expect((await run('three')).isError).toBe(false);
    expect((await svc.list()).filter(r=>r.consent_method==='grant')).toHaveLength(1);
    expect(await metrics.registry.metrics()).toMatch(/splicedock_approval_grant_used_total\{[^}]*tool="kubectl",verb="delete"[^}]*\} 1/);
    const invalid=await callCliPassthrough(cfg,'run',{args:['delete','job','four'],approval_context:'x'.repeat(501)},['echo'], unusedBroker());expect(invalid.isError).toBe(true);
  } finally {configurePassthrough({ cliProfiles: builtinCliProfiles });await store.close();}
});

it('lets no grant decide about a change after text from outside, and learns none from it',async()=>{
  const store=await SplicedockStore.open(':memory:');
  const svc=new ApprovalService({store,grantsEnabled:true,grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes});
  const cfg = cliPassthroughTool({name:'kubectl',description:'fixture',command:'echo',env:[],timeout_ms:5000,isolate_config:false});
  configurePassthrough({ cliProfiles: builtinCliProfiles, ...cliPolicyHooks({approval_subcommands:['delete'],audit:false}), approvalHookFactory: (tool,ctx)=>svc.makeHook(tool,ctx.cwd,undefined,ctx.requireStrong,ctx.approvalContext,ctx.noGrant), approvalSettler: svc});
  const noted=vi.fn();
  const run=(name:string,holds?:boolean)=>runWithCaller({profile:'test',tokenId:'fixture',authenticated:true},()=>callCliPassthrough(cfg,'run',{args:['delete','job','job-'+name,'-n','batch'],approval_context:'clean up completed batch jobs',cwd:process.cwd()},['echo'],unusedBroker(),undefined,undefined,holds===undefined?undefined:{source:'mail',holds,noted}));
  const approved=async(name:string,holds?:boolean)=>{expect((await run(name,holds)).isError).toBe(true);await svc.approve((await svc.list({status:'pending'}))[0].id,'operator');expect((await run(name,holds)).isError).toBe(false);};
  const grants=async()=>(await svc.list()).filter(r=>r.consent_method==='grant').length;
  try {
    for(const name of ['one','two','three'])await approved(name,true);
    await approved('four'); // the first of three, so none of the others has counted
    await approved('five');
    await approved('six');
    expect((await run('seven')).isError).toBe(false);
    expect(await grants()).toBe(1);
    expect(noted).not.toHaveBeenCalled(); // the rule asked, and not the text
    expect((await run('eight',false)).isError).toBe(false);
    expect(noted.mock.calls).toEqual([[]]); // it would have waited
    expect((await run('nine',true)).isError).toBe(true);
    expect(await grants()).toBe(2);
  } finally {configurePassthrough({ cliProfiles: builtinCliProfiles });await store.close();}
});
