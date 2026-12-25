import { canonicalizeArgv } from '../../../policy/operation.js';
import { ARGS_POLICY_RULE, commandText, displayArgv } from '../../../policy/args/preview.js';
import type { ConsentRow } from '../../consent/store.js';
import { escapeHtml, keyPage, type ConsentPage } from './shell.js';

const utc = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

/** `ended` aborts when nothing is left to decide here. A key prompt that is still open closes then, and
 *  only a success may still change the message. */
const SCRIPT = `
const why={bad_assertion:'The gateway did not accept this key. After too many failed checks it rejects the request.',attempts_exhausted:'Too many checks failed, so the gateway rejected the request.',origin_refused:'Open this page at the address in server.consent.origin.',not_found:'This link no longer works. The request was decided or has expired, or a newer link replaced this one.',429:'Too many tries. Wait a minute.'};
const ended=new AbortController();
const end=()=>{ended.abort();at('approve').disabled=at('reject').disabled=true};
const post=async(path,body)=>{const r=await fetch(location.pathname+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});if(r.ok)return r.json();const code=await reason(r)??r.status;throw Object.assign(Error(why[code]??'The gateway answered with HTTP '+r.status+'.'),{last:code==='not_found'||code==='attempts_exhausted'})};
const on=(id,action,yes,no)=>{const button=at(id);button.onclick=async()=>{button.disabled=true;show('');try{await action();end();show(yes)}catch(e){if(ended.signal.aborted)return;button.disabled=false;if(e.last)end();show(no+e.message)}}};
on('approve',async()=>{
const o=await post('/options');if(!o.allowCredentials.length)throw Error('No enrolled key can approve this. An administrator enrolls keys at /api/v1/webauthn/enroll.');
const id=o.id;delete o.id;o.challenge=bytes(o.challenge);o.allowCredentials=o.allowCredentials.map(c=>({...c,id:bytes(c.id)}));
const c=await navigator.credentials.get({publicKey:o,signal:ended.signal});
await post('/verify',{id,response:{id:c.id,rawId:b64(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),authenticatorAttachment:c.authenticatorAttachment,response:{clientDataJSON:b64(c.response.clientDataJSON),authenticatorData:b64(c.response.authenticatorData),signature:b64(c.response.signature),userHandle:c.response.userHandle?b64(c.response.userHandle):undefined}}});
},'Approved. The call runs when the agent sends it again.','Not approved. ');
on('reject',()=>post('/reject'),'Rejected. The call will not run.','Not rejected. ');
`;

/** In place of a request that cannot be decided here any more, or never could. */
export const deadLinkPage = (): ConsentPage => keyPage('This link does not work', `<p>The request was decided or has expired, a newer link replaced this one, or approval with security keys is turned off.</p>
<p>For a new link, open the request in the admin UI and press <b>Approve</b>.</p>`);

/** What a security key approves: the whole call, who asks and until when. */
export function consentPage(r: ConsentRow): ConsentPage {
  const isCall = r.rule === ARGS_POLICY_RULE;
  const argv = isCall ? displayArgv(r.rule, r.argv_json, r.tool) : canonicalizeArgv(JSON.parse(r.argv_json));
  const facts: [string, string | null | undefined][] = [
    ['Profile', r.profile],
    ['Token', r.token_id],
    // A tool call has no working directory.
    ['Where', isCall ? null : r.cwd],
    ['Until', utc(Math.min(r.expires_at, r.link_expires_at ?? r.expires_at))],
    // The agent got the same value with its held call.
    ['op_hash', r.op_digest?.slice(0, 16)],
  ];
  const rows = facts.flatMap(([name, value]) => (value ? [`<div><dt>${name}</dt><dd>${escapeHtml(value)}</dd></div>`] : []));
  return keyPage('Review this call', `<pre>${escapeHtml(`${r.tool} ${commandText(r.rule ?? '', argv)}`)}</pre>
<dl>${rows.join('')}</dl>
<p>Your approval lets the agent run exactly this call, once.</p>
<div class="act"><button id="reject">Reject</button><button id="approve">Approve with security key</button></div>`, SCRIPT);
}
