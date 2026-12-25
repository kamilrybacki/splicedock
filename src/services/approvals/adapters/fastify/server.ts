import { hash } from '../../consent/store.js';
import { WeakConsent } from './weak.js';
import { enrollmentPage } from './enrollment/page.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { WebAuthnConsent } from './webauthn.js';
import { consentPage, deadLinkPage } from './page.js';
import { sendPage } from './shell.js';
/** Why a request is refused. The pages for security keys show these texts to the person as they are. */
const WHY = {
  attempts_exhausted: 'Too many checks failed, so the gateway rejected the request.',
  bad_assertion: 'The gateway did not accept this key. After too many failed checks it rejects the request.',
  bad_attestation: 'No certificate in server.consent.hardware_roots fits this key, or the key is of a kind that is refused.',
  disabled: 'server.consent.enabled is false.',
  hardware_trust_unconfigured: 'server.consent.hardware_roots is empty.',
  hardware_trust_unreadable: 'An entry of server.consent.hardware_roots is not a certificate.',
  not_found: 'This link no longer works. The request was decided or has expired, or a newer link replaced this one.',
  not_pending: 'The request is not pending, or the credential is wrong, used or expired.',
  origin_refused: 'Open this page at the address in server.consent.origin.',
  unauthorized: 'Send the profile token that made the request.',
  weak_disabled: 'server.consent.weak.enabled is false.',
} as const;
type Refusal = keyof typeof WHY;
const refuse=(reply:FastifyReply,status:number,code:Refusal,message:string=WHY[code]):FastifyReply=>reply.code(status).send({error:{code,message}});
/** Rejects an approval through the approval service so grants are revoked and blocked. */
export type ConsentReject=(id:string,by:string|null)=>Promise<boolean>;
export function registerConsentRoutes(app:FastifyInstance,c:WebAuthnConsent,reject?:ConsentReject):void {
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff');
    if(!c.config.enabled) return req.method==='GET' ? sendPage(reply.code(404),deadLinkPage()) : refuse(reply,403,'disabled');
    if(req.method==='POST' && req.headers.origin!==c.config.origin) return refuse(reply,403,'origin_refused');
  });
  const config={rateLimit:{max:c.config.rate_limit_per_minute,timeWindow:'1 minute'}};
  app.get<{Params:{link:string}}>('/consent/:link',{config},async(req,reply)=>{
    const r=await c.store.lookup(req.params.link,Date.now()); if(!r)return sendPage(reply.code(404),deadLinkPage());
    c.event('link_opened');
    return sendPage(reply,consentPage(r));
  });
  app.post<{Params:{link:string}}>('/consent/:link/options',{config},async(req,reply)=>{
    try{return await c.options(req.params.link);}
    catch(error){if((error as Error).message!=='not_found')throw error;return refuse(reply,404,'not_found');}
  });
  app.post<{Params:{link:string};Body:{id:string;response:AuthenticationResponseJSON}}>('/consent/:link/verify',{config},async(req,reply)=>{
    const row=await c.store.lookup(req.params.link,Date.now());
    if(!row)return refuse(reply,404,'not_found');
    if(!req.body || typeof req.body.id!=='string' || !req.body.response || !await c.verify(req.params.link,req.body.id,req.body.response)){
      const after=await c.store.get(row.id);
      if(after?.status==='rejected' && after.consent_attempts>=c.config.max_attempts)return refuse(reply,429,'attempts_exhausted');
      // Another key, a rejection or a newer link was faster.
      return await c.store.lookup(req.params.link,Date.now()) ? refuse(reply,400,'bad_assertion') : refuse(reply,404,'not_found');
    }
    return {data:{status:'approved'}};
  });
  app.post<{Params:{link:string}}>('/consent/:link/reject',{config},async(req,reply)=>{
    const row=await c.store.lookup(req.params.link,Date.now());
    if(!row)return refuse(reply,404,'not_found');
    // Via the service, a link reject must revoke and block like any other reject.
    if(reject){if(!await reject(row.id,'consent_link'))return refuse(reply,404,'not_found');}
    else{if(!await c.store.reject(req.params.link,Date.now()))return refuse(reply,404,'not_found');c.event('rejected');}
    return {data:{status:'rejected'}};
  });
}
export function registerEnrollmentRoutes(app:FastifyInstance,c:WebAuthnConsent):void {
  /** Why nobody can enroll a key from where the request comes. A browser always names its origin in a POST. */
  const obstacle=({headers:{origin}}:FastifyRequest):Refusal|undefined=>
    !c.config.enabled ? 'disabled' : origin!==undefined && origin!==c.config.origin ? 'origin_refused' : c.trustProblem();
  app.get('/api/v1/webauthn/enroll',async(_req,reply)=>
    c.config.enabled ? sendPage(reply,enrollmentPage()) : refuse(reply,403,'disabled'));
  app.post('/api/v1/webauthn/register/options',async(req,reply)=>{
    const code=obstacle(req);
    return code ? refuse(reply,403,code) : await c.registrationOptions(req.adminIdentity!);
  });
  app.post<{Body:{id:string;label:string;response:RegistrationResponseJSON}}>('/api/v1/webauthn/register/verify',async(req,reply)=>{
    const b=req.body;
    const code=obstacle(req);
    if(code)return refuse(reply,403,code);
    if(!b || typeof b.id!=='string' || typeof b.label!=='string' || !/^[\w -]{1,64}$/.test(b.label) || !await c.register(req.adminIdentity!,b.id,b.label,b.response))return refuse(reply,400,'bad_attestation');
    return {data:{id:b.response.id,label:b.label}};
  });
  app.get('/api/v1/webauthn/credentials',async(_req,reply)=>reply.header('Cache-Control','no-store').send({data:await c.keys()}));
  app.delete<{Params:{id:string}}>('/api/v1/webauthn/credentials/:id',async(req,reply)=>{
    const n=(await c.store.db.prepare('UPDATE webauthn_credentials SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(),req.params.id)).changes;
    if(!n)return refuse(reply,404,'not_found','No active key has this id.');
    return {data:{status:'revoked'}};
  });
  const weakConfig=(c.config as typeof c.config & {weak?:{enabled:boolean;ttl_seconds:number;max_attempts:number}}).weak;
  const weak=new WeakConsent(c.store,weakConfig?.enabled??false,(weakConfig?.ttl_seconds??120)*1000,weakConfig?.max_attempts??3);
  app.post<{Params:{id:string}}>('/api/v1/profile-tokens/:id/consent-credential',async(req,reply)=>{
    if(!weak.enabled)return refuse(reply,403,'weak_disabled');
    const credential=await weak.issue(req.params.id);
    if(!credential)return refuse(reply,404,'not_found','Active token not found.');
    return reply.header('Cache-Control','no-store').send({data:{credential}});
  });
}

export function registerWeakConsentRoutes(app:FastifyInstance,c:WebAuthnConsent):void {
  const weakConfig=c.config.weak;
  const weak=new WeakConsent(c.store,weakConfig?.enabled??false,(weakConfig?.ttl_seconds??120)*1000,weakConfig?.max_attempts??3,(event,latency)=>c.event(event,latency,"weak"));
  app.post<{Params:{id:string};Body:{credential?:string}}>('/api/v1/consent/weak/:id/approve',{config:{rateLimit:{max:c.config.rate_limit_per_minute,timeWindow:'1 minute'}}},async(req,reply)=>{
    if(!weak.enabled)return refuse(reply,403,'weak_disabled');
    const bearer=req.headers.authorization;
    const token=typeof bearer==='string' && bearer.startsWith('Bearer ') ? await c.store.db.prepare('SELECT id FROM profile_tokens WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)').get(hash(bearer.slice(7)),Date.now()) as {id:string}|undefined : undefined;
    const row=await c.store.get(req.params.id);
    if(token && row && row.token_id!==token.id)c.event('binding_refused',undefined,'weak');
    if(!token || !row || row.token_id!==token.id)return refuse(reply,401,'unauthorized');
    if(row?.status==='rejected' && row.consent_attempts>=weak.maxAttempts)return refuse(reply,429,'attempts_exhausted');
    if(!await weak.approve(req.params.id,typeof req.body?.credential==='string'?req.body.credential:'')){
      const locked=await c.store.get(req.params.id);
      if(locked?.status==='rejected' && locked.consent_attempts>=weak.maxAttempts)return refuse(reply,429,'attempts_exhausted');
      return refuse(reply,409,'not_pending');
    }
    return {data:{status:'approved'}};
  });
}
