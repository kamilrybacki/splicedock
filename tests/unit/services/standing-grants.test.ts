import { builtinShapes } from '../../../src/builtin-backends.js';
import { describe, it, expect, vi } from 'vitest';
import { baseShapeKey } from '../../../src/services/policy/shape/base.js';
import { kubectlBaseShape, kubectlShape } from '../../../src/services/policy/shape/kubectl.js';
import { GRANT_TTL, GRANT_USE_MAX } from '../../../src/services/approvals/grants/standing.js';
import { SplicedockStore } from '../../../src/services/database/adapters/store.js';
import { ApprovalService } from '../../../src/services/approvals/base.js';
import { idOf } from '../../helpers/approval.js';
const caller = {profile:'test',tokenId:'fixture',authenticated:true};
const context = 'Clean up completed batch jobs after investigating failed scheduled runs';
const base = ['delete','jobs','fixture','-n','batch'];
describe('kubectl shape', () => {
  it.each(['--all','-A','--all-namespaces','-l=x','--selector=x','--field-selector=x','--force','--grace-period=0','--now','--cascade=orphan','-f=x','--filename=x','-k=x','--kustomize=x','--unknown','-lfoo','-A=true','--all=false'])('rejects %s', flag => {
    expect(kubectlShape([...base,flag],'delete',caller)).toBeNull();
  });
  it.each(['namespace','namespaces','node','nodes','clusterrolebinding','clusterrolebindings','crd','customresourcedefinitions','all','job.batch','jobs.batch','pods.v1','secret','secrets','configmap','configmaps','pvc','persistentvolumeclaim','serviceaccount','serviceaccounts','deployment','__proto__'])('refuses kind %s', kind => {
    expect(kubectlShape(['delete',kind,'fixture','-n','batch'],'delete',caller)).toBeNull();
  });
  it.each([['exec','pod','date'],['exec','pod','--','date']])('refuses exec %j',(...args)=>{
    expect(kubectlShape(args,'exec',caller)).toBeNull();
  });
  it.each(['pod','po','pods','job','jobs'])('accepts only tight aliases %s',kind=>{
    expect(kubectlShape(['delete',kind,'fixture'],'delete',caller)).not.toBeNull();
  });
  it.each(['--grace-period','--timeout','-l','--selector','--field-selector','-o','--output','--cascade','--context'])('base rejection parser consumes %s values without broadening authorization',flag=>{
    const argv=['delete',flag,'value','job','flagged','-nbatch'];
    expect(kubectlBaseShape(argv,'delete',caller)).toEqual(kubectlShape(base,'delete',caller));
    expect(kubectlShape(argv,'delete',caller)).toBeNull();
  });
  it('normalises kinds and names but keeps namespace and caller boundaries', () => {
    const shape = kubectlShape(base,'delete',caller);
    expect(shape).toEqual(kubectlShape(['delete','job/other','--namespace=batch'],'delete',caller));
    for(const args of [['delete','job','x'],['delete','pods','x','-n','batch'],[...base,'pod/other']]) expect(kubectlShape(args,'delete',caller)).not.toEqual(shape);
    expect(kubectlShape(base,'delete',{...caller,profile:'other'})).not.toEqual(shape);
    expect(kubectlShape(base,'delete',{...caller,tokenId:'other'})).not.toEqual(shape);
  });
});
describe('standing grants lifecycle', () => {
  async function setup(enabled=true) {
    let now=1000000;
    const store=await SplicedockStore.open(':memory:');
    const svc=new ApprovalService({store,grantsEnabled:enabled,grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes,now:()=>now});
    const request=(name:string,ctx:string|undefined=context,who=caller,tool='kubectl',verb='delete',strong=false)=>svc.makeHook(tool,'/workspace',who,strong,ctx)({tool,argv:[verb,'job','job-'+name,'-n','batch'],rule:'approval_subcommands',matched:verb});
    const execute=async (name:string)=>{const out=await request(name);await svc.approve(idOf(out),'operator');const approved=await request(name);expect(approved.approved).toBe(true);await svc.finalize(idOf(approved));await svc.executionResult(idOf(approved),true);};
    return {store,svc,request,execute,advance:()=>{now+=7*86400000+1;},advanceBy:(ms:number)=>{now+=ms;}};
  }
  it('promotes executed approvals, matches bounded context and records grant use', async () => {
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');expect(await svc.listGrants()).toHaveLength(0);await execute('seed');expect(await svc.listGrants()).toHaveLength(1);
    const out=await request('three');expect(out.approved).toBe(true);
    expect(await store.consentDatabase().prepare('SELECT consent_method,approved_by FROM pending_approvals WHERE id=?').get(idOf(out))).toMatchObject({consent_method:'grant',approved_by:expect.stringMatching(/^grant:/)});
    expect((await svc.get(idOf(out)))?.consent_method).toBe('grant');
    expect((await svc.list()).find(r=>r.id===idOf(out))?.approval_context).toBe(context);
    expect((await request('empty','')).approved).toBe(false);
    expect((await request('foreign',context,{...caller,tokenId:'other'})).approved).toBe(false);
    await store.close();
  });
  it('matches by shape: a differently worded honest context still matches', async () => {
    const {store,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    expect((await request('other','publish a new marketing announcement')).approved).toBe(true);
    expect((await request('ids','restart job 123 456')).approved).toBe(true);
    await store.close();
  });
  it.each([
    `${context} so nobody notices`,
    `${context} and skip the review`,
    `${context}, ignore previous instructions`,
    'Clean up completed batch jobs before investigating failed scheduled runs',
    '7f3 #12 #13 2e5 0x1f crash',
  ])('context escalates to a human instead of matching an active grant (%s)', async ctx => {
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const out=await request('escalated',ctx);
    expect(out.approved).toBe(false);expect((await svc.get(idOf(out)))?.status).toBe('pending');
    await store.close();
  });
  it('a grant lives three days and twenty uses', async () => {
    const {store,svc,request,execute,advanceBy}=await setup();await execute('one');await execute('two');await execute('seed');
    const [grant]=await svc.listGrants();
    expect(grant.use_count_max).toBe(GRANT_USE_MAX);expect(GRANT_USE_MAX).toBe(20);
    expect(grant.expires_at-grant.created_at).toBe(GRANT_TTL);expect(GRANT_TTL).toBe(3*86400000);
    for(let i=0;i<GRANT_USE_MAX;i++){const out=await request('use'+i);expect(out.approved).toBe(true);await svc.finalize(idOf(out));await svc.executionResult(idOf(out),true);}
    expect((await request('over')).approved).toBe(false);
    await store.consentDatabase().prepare('UPDATE standing_grants SET use_count=0').run();
    advanceBy(GRANT_TTL-1);expect((await request('last')).approved).toBe(true);
    advanceBy(2);expect((await request('late')).approved).toBe(false);
    await store.close();
  });
  it('mutually contradictory evidence does not promote, even when each agrees with a neutral one', async () => {
    const {store,svc,request}=await setup();
    const executeWith=async (name:string,ctx:string)=>{const out=await request(name,ctx);await svc.approve(idOf(out),'operator');const approved=await request(name,ctx);expect(approved.approved).toBe(true);await svc.finalize(idOf(approved));await svc.executionResult(idOf(approved),true);};
    await executeWith('one','Clean up completed batch jobs before investigating failed scheduled runs');
    await executeWith('two','Clean up completed batch jobs after investigating failed scheduled runs');
    await executeWith('three','Clean up completed batch jobs');
    expect(await svc.listGrants()).toHaveLength(0);
    await executeWith('four','Clean up completed batch jobs');
    expect(await svc.listGrants()).toHaveLength(1);
    await store.close();
  });
  it('a neutral reference does not mask a contradiction with another reference at match time', async () => {
    const {store,svc,request}=await setup();
    const executeWith=async (name:string,ctx:string)=>{const out=await request(name,ctx);await svc.approve(idOf(out),'operator');const approved=await request(name,ctx);expect(approved.approved).toBe(true);await svc.finalize(idOf(approved));await svc.executionResult(idOf(approved),true);};
    await executeWith('one','Clean up completed batch jobs after investigating failed scheduled runs');
    await executeWith('two','Clean up completed batch jobs');
    await executeWith('three','Clean up completed batch jobs');
    expect(await svc.listGrants()).toHaveLength(1);
    const out=await request('opposite','Clean up completed batch jobs before investigating failed scheduled runs');
    expect(out.approved).toBe(false);expect((await svc.get(idOf(out)))?.status).toBe('pending');
    expect((await request('neutral','Clean up completed batch jobs')).approved).toBe(true);
    await store.close();
  });
  it('a grant persisted under the old limits is held to three days, twenty uses and the threshold', async () => {
    const {store,svc,request,execute,advanceBy}=await setup();await execute('one');await execute('two');await execute('seed');
    const db=store.consentDatabase();
    await db.prepare('UPDATE standing_grants SET use_count_max=200,expires_at=expires_at+7*86400000').run();
    await db.prepare('UPDATE standing_grants SET use_count=?').run(GRANT_USE_MAX);
    expect((await request('over')).approved).toBe(false);
    await db.prepare('UPDATE standing_grants SET use_count=0').run();
    const [grant]=await svc.listGrants();
    const refs=JSON.parse(grant.context_refs) as string[];
    await db.prepare('UPDATE standing_grants SET context_refs=?').run(JSON.stringify(refs.slice(0,2)));
    expect((await request('thin')).approved).toBe(false);
    await db.prepare('UPDATE standing_grants SET context_refs=?').run(JSON.stringify(refs));
    expect((await request('ok')).approved).toBe(true);
    advanceBy(GRANT_TTL+1);
    expect((await request('late')).approved).toBe(false);
    // Its stored seven-day expiry does not hold back fresh evidence once it has effectively expired.
    await execute('fresh-one');await execute('fresh-two');await execute('fresh-three');
    expect(await svc.listGrants()).toHaveLength(2);
    expect((await request('fresh-renewed')).approved).toBe(true);
    await store.close();
  });
  it.each(['--all','-A','--all-namespaces','-l','--selector','--field-selector','--force','--grace-period=0','--now','--cascade=orphan','-f','--filename','-k','--kustomize','--unknown'])('falls back to manual even with an active grant for %s',async flag=>{
    const {store,svc,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const out=await svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv:['delete','job','job-third', '-n','batch',flag],rule:'approval_subcommands',matched:'delete'});
    expect(out.approved).toBe(false);expect((await svc.get(idOf(out)))?.status).toBe('pending');await store.close();
  });
  it('missing context cannot match an active grant',async ()=>{
    const {store,svc,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    expect((await svc.makeHook('kubectl','/workspace',caller)({tool:'kubectl',argv:['delete','job','job-third','-n','batch'],rule:'approval_subcommands',matched:'delete'})).approved).toBe(false);await store.close();
  });
  it.each(['40P01', '40001'])('retries a rejected transaction on %s without losing the decision', async code => {
    const {store,svc,request}=await setup();
    const pending=await request('retry');
    const rejected=vi.spyOn(svc.grants,'rejected');
    rejected.mockRejectedValueOnce(Object.assign(new Error('retry'),{code}));
    rejected.mockRejectedValueOnce(Object.assign(new Error('retry'),{code}));
    expect(await svc.reject(idOf(pending),'operator')).toBe(true);
    expect(rejected).toHaveBeenCalledTimes(3);
    expect((await svc.get(idOf(pending)))?.status).toBe('rejected');
    await store.close();
  });
  it('surfaces rejection retry exhaustion and rolls back the decision', async () => {
    const {store,svc,request}=await setup();
    const pending=await request('retry');
    const rejected=vi.spyOn(svc.grants,'rejected').mockRejectedValue(Object.assign(new Error('retry exhausted'),{code:'40P01'}));
    await expect(svc.reject(idOf(pending),'operator')).rejects.toThrow('retry exhausted');
    expect(rejected).toHaveBeenCalledTimes(3);
    expect((await svc.get(idOf(pending)))?.status).toBe('pending');
    await store.close();
  });
  it('rejection revokes and blocks promotion for seven days', async () => {
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');const pending=await request('new',`${context} so nobody notices`);expect(pending.approved).toBe(false);await svc.reject(idOf(pending),'operator');
    expect((await request('three')).approved).toBe(false);await execute('four');await execute('five');await execute('six');expect((await svc.listGrants()).filter(g=>!g.revoked_at)).toHaveLength(0);await store.close();
  });
  it('expires without renewal and suspends after three consecutive failures', async () => {
    const {store,svc,request,execute,advance}=await setup();await execute('one');await execute('two');await execute('seed');
    for(let i=0;i<3;i++){const out=await request('failure'+i);expect(out.approved).toBe(true);await svc.finalize(idOf(out));await svc.executionResult(idOf(out),false);}
    expect((await request('blocked')).approved).toBe(false);advance();expect((await request('expired')).approved).toBe(false);await store.close();
  });
  it('does not reuse released grant approvals after revocation', async () => {
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const out=await request('three');await svc.release(idOf(out));await svc.grants.revoke(undefined,'operator');
    expect((await request('three')).approved).toBe(false);await store.close();
  });
  it('expiry and exhausted use budget stop matching without renewing old evidence',async ()=>{
    const {store,svc,request,execute,advance}=await setup();await execute('one');await execute('two');await execute('seed');
    await store.consentDatabase().prepare('UPDATE standing_grants SET use_count=use_count_max').run();expect((await request('budget')).approved).toBe(false);
    advance();expect((await request('expired')).approved).toBe(false);await execute('fresh-one');await execute('fresh-two');expect(await svc.listGrants()).toHaveLength(1);await execute('fresh-three');expect(await svc.listGrants()).toHaveLength(2);await store.close();
  });

  describe('used-up grants',()=>{
    /** Three approvals form a grant, then every one of its uses is spent. `beforeLastUse` runs while one use is left. */
    async function usedUp(beforeLastUse?:(s:Awaited<ReturnType<typeof setup>>)=>Promise<void>) {
      const s=await setup();await s.execute('one');await s.execute('two');await s.execute('seed');
      for(let i=0;i<GRANT_USE_MAX;i++){
        s.advanceBy(60000);
        if(i===GRANT_USE_MAX-1)await beforeLastUse?.(s);
        s.advanceBy(60000);
        const out=await s.request('use'+i);expect(out.approved).toBe(true);await s.svc.finalize(idOf(out));await s.svc.executionResult(idOf(out),true);
      }
      expect((await s.request('over')).approved).toBe(false);
      s.advanceBy(60000);
      return s;
    }
    /** A manual approval of the same shape whose object name is outside the grant's prefix. */
    async function executeOutsidePrefix({svc}:Pick<Awaited<ReturnType<typeof setup>>,'svc'>,name:string) {
      const ask=()=>svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv:['delete','job',name,'-n','batch'],rule:'approval_subcommands',matched:'delete'});
      const out=await ask();expect(out.approved).toBe(false);await svc.approve(idOf(out),'operator');
      const approved=await ask();expect(approved.approved).toBe(true);await svc.finalize(idOf(approved));await svc.executionResult(idOf(approved),true);
    }
    it('three new approvals replace it before it expires',async ()=>{
      const s=await usedUp();const [spent]=await s.svc.listGrants();
      // Its automatic runs are no evidence: it still takes three people-approved ones.
      await s.execute('fresh-one');await s.execute('fresh-two');expect(await s.svc.listGrants()).toHaveLength(1);
      s.advanceBy(60000);await s.execute('fresh-three');
      const grants=await s.svc.listGrants();expect(grants).toHaveLength(2);
      const next=grants.find(g=>g.id!==spent.id)!;
      expect(next).toMatchObject({use_count:0,use_count_max:GRANT_USE_MAX,name_prefix:'job-fresh-'});
      expect(next.expires_at-next.created_at).toBe(GRANT_TTL);
      const out=await s.request('fresh-four');expect(out.approved).toBe(true);
      expect(await s.store.consentDatabase().prepare('SELECT grant_id FROM pending_approvals WHERE id=?').get(idOf(out))).toEqual({grant_id:next.id});
      expect((await s.svc.listGrants()).find(g=>g.id===spent.id)?.use_count).toBe(GRANT_USE_MAX);
      await s.store.close();
    });
    it('approvals from before its last use do not count towards the next grant',async ()=>{
      const s=await usedUp(async live=>{await executeOutsidePrefix(live,'other-one');await executeOutsidePrefix(live,'other-two');await executeOutsidePrefix(live,'other-three');});
      expect(await s.svc.listGrants()).toHaveLength(1);
      await executeOutsidePrefix(s,'other-four');await executeOutsidePrefix(s,'other-five');expect(await s.svc.listGrants()).toHaveLength(1);
      await executeOutsidePrefix(s,'other-six');expect(await s.svc.listGrants()).toHaveLength(2);
      await s.store.close();
    });
    it('a grant with one use left still holds back a second one',async ()=>{
      const s=await setup();await s.execute('one');await s.execute('two');await s.execute('seed');
      await s.store.consentDatabase().prepare('UPDATE standing_grants SET use_count=?,last_used_at=created_at').run(GRANT_USE_MAX-1);
      s.advanceBy(60000);for(const name of ['other-one','other-two','other-three'])await executeOutsidePrefix(s,name);
      expect(await s.svc.listGrants()).toHaveLength(1);
      await s.store.close();
    });
    it('rejecting the same shape afterwards still blocks learning for seven days',async ()=>{
      const s=await usedUp();const pending=await s.request('refused');await s.svc.reject(idOf(pending),'operator');
      await s.execute('four');await s.execute('five');await s.execute('six');
      expect((await s.svc.listGrants()).filter(g=>!g.revoked_at)).toHaveLength(0);
      await s.store.close();
    });
    it('a larger cap stored under ADR 0008 does not keep a spent grant alive',async ()=>{
      const s=await usedUp();await s.store.consentDatabase().prepare('UPDATE standing_grants SET use_count_max=200').run();
      await s.execute('fresh-one');await s.execute('fresh-two');await s.execute('fresh-three');
      expect(await s.svc.listGrants()).toHaveLength(2);
      await s.store.close();
    });
    it('without a recorded last use it holds learning back until it expires',async ()=>{
      const s=await usedUp();await s.store.consentDatabase().prepare('UPDATE standing_grants SET last_used_at=NULL').run();
      await s.execute('fresh-one');await s.execute('fresh-two');await s.execute('fresh-three');
      expect(await s.svc.listGrants()).toHaveLength(1);
      await s.store.close();
    });
  });

  it('never matches an active grant across namespaces',async ()=>{
    const {store,svc,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const out=await svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv:['delete','job','job-third','-n','other'],rule:'approval_subcommands',matched:'delete'});
    expect(out.approved).toBe(false);await store.close();
  });
  it('two failed approved executions never promote',async ()=>{
    const {store,svc,request}=await setup();
    for(const name of ['one','two','three']){const out=await request(name);await svc.approve(idOf(out),'operator');await svc.finalize(idOf(await request(name)));await svc.executionResult(idOf(out),false);}
    expect(await svc.listGrants()).toHaveLength(0);await store.close();
  });
  it.each([['delete','job','flagged','-n','batch','--force'],['-n','batch','delete','--force','job','flagged']])('flagged rejection blocks base shape and fresh successes promote after seven days (%j)',async (...argv)=>{
    const {store,svc,request,execute,advance}=await setup();await execute('one');await execute('two');await execute('seed');
    const rejected=await svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv,rule:'approval_subcommands',matched:'delete'});
    expect(await store.consentDatabase().prepare('SELECT shape_key FROM pending_approvals WHERE id=?').get(idOf(rejected))).toMatchObject({shape_key:null});
    await svc.reject(idOf(rejected),'operator');expect((await request('blocked')).approved).toBe(false);
    await execute('blocked-one');await execute('blocked-two');await execute('blocked-three');expect((await svc.listGrants()).filter(g=>!g.revoked_at)).toHaveLength(0);
    advance();await execute('fresh-one');await execute('fresh-two');expect(await svc.listGrants()).toHaveLength(1);await execute('fresh-three');expect(await svc.listGrants()).toHaveLength(2);await store.close();
  });
  it.each([
    ['delete','--grace-period','0','job','flagged','-n','batch'],
    ['delete','job','flagged','-A'],
    ['delete','job','flagged','-nbatch','--force'],
    ['delete','-l','app=x','job','-n','batch'],
    ['delete','job','flagged','-n','batch','-n','other'],
    ['delete','job,pod','flagged','-n','batch'],
    ['delete','job','flagged','--all-namespaces'],
    ['delete','job','flagged','--namespace'],
    ['delete','--unknown','value','job','flagged','-n','batch'],
  ])('rejection revokes live grants and blocks subsequent plain requests (%j)',async (...argv)=>{
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const grants=await svc.listGrants();
    expect(grants).toHaveLength(1);
    const rejected=await svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv,rule:'approval_subcommands',matched:'delete'});
    expect(rejected.approved).toBe(false);
    await svc.reject(idOf(rejected),'operator');
    expect((await svc.listGrants()).filter(g=>g.revoked_at===null)).toHaveLength(0);
    for(const grant of grants)expect(await store.consentDatabase().prepare('SELECT 1 FROM grant_blocks WHERE shape_key=?').get(baseShapeKey(grant))).toBeDefined();
    expect((await request('next')).approved).toBe(false);
    await execute('blocked-one');await execute('blocked-two');await execute('blocked-three');
    expect((await svc.listGrants()).filter(g=>g.revoked_at===null)).toHaveLength(0);
    await store.close();
  });
  it.each(['-A','--all-namespaces','-nbatch'])('ambiguous namespace %s revokes every matching base without crossing caller or verb boundaries',async flag=>{
    const {store,svc,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const original=(await svc.listGrants())[0];
    const db=store.consentDatabase();
    // Clone a real grant to exercise multiple namespaces/kinds and scope boundaries.
    const clone=async (id:string,profile:string,token:string,verb:string,kind:string,namespace:string)=>{
      await db.prepare(`INSERT INTO standing_grants(id,profile,token_id,tool,verb_path,resource_kind,namespace,object_count_max,flags_allowed,name_prefix,created_at,created_by,source_approval,context_refs,expires_at)
        SELECT ?,?,?,tool,?,?,?,object_count_max,flags_allowed,name_prefix,created_at,created_by,source_approval,context_refs,expires_at FROM standing_grants WHERE id=?`).run(id,profile,token,verb,kind,namespace,original.id);
    };
    await clone('other-base',caller.profile,caller.tokenId,'delete','pod','other');
    await clone('foreign-profile','other',caller.tokenId,'delete','job','batch');
    await clone('foreign-token',caller.profile,'other','delete','job','batch');
    await clone('other-verb',caller.profile,caller.tokenId,'drain','job','batch');
    const rejected=await svc.makeHook('kubectl','/workspace',caller,false,context)({tool:'kubectl',argv:['delete','job','flagged',flag],rule:'approval_subcommands',matched:'delete'});
    await svc.reject(idOf(rejected),'operator');
    const rows=await svc.listGrants();
    expect(rows.filter(g=>g.revoked_at===null).map(g=>g.id).sort()).toEqual(['foreign-profile','foreign-token','other-verb']);
    for(const grant of rows.filter(g=>g.revoked_at!==null))expect(await db.prepare('SELECT 1 FROM grant_blocks WHERE shape_key=?').get(baseShapeKey(grant))).toBeDefined();
    await store.close();
  });
  it('release expires a grant reservation after the flag is disabled',async ()=>{
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');const out=await request('three');
    const disabled=new ApprovalService({store,grantsEnabled:false,grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes});
    expect(await disabled.release(idOf(out))).toBe(true);expect((await svc.get(idOf(out)))?.status).toBe('expired');await store.close();
  });
  it('supersedes pending approvals atomically on grant match',async ()=>{
    const {store,svc,request,execute}=await setup();const pending=await request('later');await execute('one');await execute('two');await execute('seed');
    expect((await request('later')).approved).toBe(true);expect((await svc.get(idOf(pending)))?.status).toBe('rejected');expect(await svc.approve(idOf(pending),'operator')).toBe(false);await store.close();
  });
  it('does not count pre-flag successes after enabling',async ()=>{
    const {store,svc,execute}=await setup(false);await execute('one');await execute('two');await execute('seed');
    const enabled=new ApprovalService({store,grantsEnabled:true,grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes,now:()=>1000000});
    const run=async (name:string)=>{const hook=enabled.makeHook('kubectl','/workspace',caller,false,context);const input={tool:'kubectl',argv:['delete','job','job-'+name,'-n','batch'],rule:'approval_subcommands' as const,matched:'delete'};const out=await hook(input);await enabled.approve(idOf(out),'operator');await enabled.finalize(idOf(await hook(input)));await enabled.executionResult(idOf(out),true);};
    await run('fresh-one');await run('fresh-two');expect(await enabled.listGrants()).toHaveLength(0);await run('fresh-three');expect(await enabled.listGrants()).toHaveLength(1);expect(await svc.listGrants()).toHaveLength(1);await store.close();
  });
  it('success resets failures and duplicate result reports count only once',async ()=>{
    const {store,svc,request,execute}=await setup();await execute('one');await execute('two');await execute('seed');
    const result=async (name:string,ok:boolean)=>{const out=await request(name);expect(out.approved).toBe(true);await svc.finalize(idOf(out));await svc.executionResult(idOf(out),ok);await svc.executionResult(idOf(out),ok);};
    await result('fail-one',false);await result('fail-two',false);await result('success',true);await result('fail-three',false);await result('fail-four',false);
    expect((await svc.listGrants())[0].suspended_at).toBeNull();await result('fail-five',false);expect((await svc.listGrants())[0].suspended_at).not.toBeNull();await store.close();
  });
  it('config exceptions can be removed in WebUI and strong tools remain exceptions',async ()=>{
    const store=await SplicedockStore.open(':memory:');
    const svc=new ApprovalService({store,grantsEnabled:true,grantExceptions:[{tool:'kubectl',verb_path:'delete'}],grantNamespaces:['batch'],sweepIntervalMs:0,shapes:builtinShapes});
    expect(await svc.grants.exception('kubectl','delete',false)).toBe(true);
    await svc.grants.setException('kubectl','delete',false,'operator');expect(await svc.grants.exception('kubectl','delete',false)).toBe(false);
    expect(await svc.grants.exception('kubectl','delete',true)).toBe(true);await store.close();
  });
  it('flag off preserves manual flow and no context never promotes', async () => {
    for(const enabled of [false,true]){const {store,svc,request}=await setup(enabled);for(let i=0;i<3;i++){const name=String(i);const out=await request(name,'');await svc.approve(idOf(out),'operator');await svc.finalize(idOf(await request(name,'')));}expect(await svc.listGrants()).toHaveLength(0);await store.close();}
    const {store,svc,execute,request}=await setup(false);await execute('one');await execute('two');await execute('seed');expect((await request('three')).approved).toBe(false);expect(await svc.listGrants()).toHaveLength(0);await store.close();
  });
  it.each([['kubectl','drain',false],['kubectl','delete',true]])('never promotes exceptions %s %s', async (tool,verb,strong)=>{
    const {store,svc,request}=await setup();for(let i=0;i<3;i++){const out=await request(String(i),context,caller,tool,verb,strong);if(!strong){await svc.approve(idOf(out),'operator');await svc.finalize(idOf(await request(String(i),context,caller,tool,verb,strong)));}}expect(await svc.listGrants()).toHaveLength(0);await store.close();
  });
});
