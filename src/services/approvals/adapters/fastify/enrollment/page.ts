import { keyPage, type ConsentPage } from '../shell.js';

const SCRIPT = `
const why={disabled:'server.consent.enabled is false.',hardware_trust_unconfigured:'server.consent.hardware_roots is empty.',bad_attestation:'No certificate in server.consent.hardware_roots fits this key, or the key is of a kind that is refused.'};
const post=async(path,body)=>{const r=await fetch('/api/v1/webauthn/register/'+path,{method:'POST',headers:{'Content-Type':'application/json','x-splicedock-csrf':'1'},body:JSON.stringify(body||{})});if(r.ok)return r.json();const code=(await r.json().catch(()=>({}))).error?.code??'HTTP '+r.status;throw Error(code+(why[code]?'. '+why[code]:''))};
at('enroll').onclick=async()=>{const label=at('label').value;if(!/^[\\w -]{1,64}$/.test(label))return show('Use letters, digits, spaces, - and _ for the label.');show('');try{
const o=await post('options');const id=o.id;delete o.id;o.challenge=bytes(o.challenge);o.user.id=bytes(o.user.id);o.excludeCredentials=o.excludeCredentials.map(c=>({...c,id:bytes(c.id)}));
const c=await navigator.credentials.create({publicKey:o});
const {data}=await post('verify',{id,label,response:{id:c.id,rawId:b64(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment,clientExtensionResults:c.getClientExtensionResults(),response:{clientDataJSON:b64(c.response.clientDataJSON),attestationObject:b64(c.response.attestationObject),transports:c.response.getTransports()}}});
show('Key registered. Its id, which you need to revoke it: '+data.id);}catch(e){show('Registration refused: '+e.message)}};
`;

export const enrollmentPage = (): ConsentPage => keyPage('Enroll a security key', `<p>Use a physical FIDO2 key with a PIN. Enroll two keys: one to work with, and one to keep in a safe place. Synced passkeys and keys without an increasing signature counter are refused.</p>
<label for="label">Label</label><input id="label" maxlength="64" value="primary">
<div class="act"><button id="enroll">Enroll security key</button></div>`, SCRIPT);
