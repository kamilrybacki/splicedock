import { canonicalizeArgv } from '../../../policy/operation.js';
import { ARGS_POLICY_RULE, commandText, displayArgv } from '../../../policy/args/preview.js';
import type { ConsentRow } from '../../consent/store.js';
import { escapeHtml, keyPage, type ConsentPage } from './shell.js';

const utc = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

const SCRIPT = `
const why={400:'The gateway did not accept this key. After too many failed checks it rejects the request.',403:'Open this page at the address in server.consent.origin.',404:'This link no longer works. The request was decided or has expired, or a newer link replaced this one.',429:'Too many tries. Wait a minute.'};
const post=async(path,body)=>{const r=await fetch(location.pathname+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});if(!r.ok)throw Error(why[r.status]??'The gateway answered with HTTP '+r.status+'.');return r.json()};
const done=text=>{at('approve').disabled=at('reject').disabled=true;show(text)};
at('approve').onclick=async()=>{show('');try{
const o=await post('/options');if(!o.allowCredentials.length)return show('No enrolled key can approve this. An administrator enrolls keys at /api/v1/webauthn/enroll.');
const id=o.id;delete o.id;o.challenge=bytes(o.challenge);o.allowCredentials=o.allowCredentials.map(c=>({...c,id:bytes(c.id)}));
const c=await navigator.credentials.get({publicKey:o});
await post('/verify',{id,response:{id:c.id,rawId:b64(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),authenticatorAttachment:c.authenticatorAttachment,response:{clientDataJSON:b64(c.response.clientDataJSON),authenticatorData:b64(c.response.authenticatorData),signature:b64(c.response.signature),userHandle:c.response.userHandle?b64(c.response.userHandle):undefined}}});
done('Approved. The call runs when the agent sends it again.');}catch(e){show('Not approved. '+e.message)}};
at('reject').onclick=async()=>{try{await post('/reject');done('Rejected. The call will not run.')}catch(e){show('Not rejected. '+e.message)}};
`;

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
