import { keyPage, type ConsentPage } from '../shell.js';

const SCRIPT = `
at('enroll').onclick=async()=>{const label=at('label').value;if(!/^[\\w -]{1,64}$/.test(label))return show('Use letters, digits, spaces, - and _ for the label.');show('');at('enroll').disabled=true;try{
const o=await send('/api/v1/webauthn/register/options');const id=o.id;delete o.id;o.challenge=bytes(o.challenge);o.user.id=bytes(o.user.id);o.excludeCredentials=o.excludeCredentials.map(c=>({...c,id:bytes(c.id)}));
const c=await navigator.credentials.create({publicKey:o});
const {data}=await send('/api/v1/webauthn/register/verify',{id,label,response:{id:c.id,rawId:b64(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment,clientExtensionResults:c.getClientExtensionResults(),response:{clientDataJSON:b64(c.response.clientDataJSON),attestationObject:b64(c.response.attestationObject),transports:c.response.getTransports()}}},true);
show('Key enrolled. Its id, which you need to revoke it: '+data.id);}catch(e){show(e.unsure?e.message+' The key may be enrolled all the same: GET /api/v1/webauthn/credentials lists the keys.':'Not enrolled: '+(e.refusal?e.refusal+'. ':'')+e.message)}finally{at('enroll').disabled=false}};
`;

export const enrollmentPage = (): ConsentPage => keyPage('Enroll a security key', `<p>Use a physical FIDO2 key with a PIN. Enroll two keys: one to work with, and one to keep in a safe place. Synced passkeys and keys without an increasing signature counter are refused.</p>
<label for="label">Label</label><input id="label" maxlength="64" value="primary">
<div class="act"><button id="enroll">Enroll security key</button></div>`, SCRIPT);
