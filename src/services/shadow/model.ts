import type { Prediction, Provider, ShadowFeatures } from '../../contracts/outbound/shadow/model.js';

/** No endpoint or credentials are inferred from process environment. Deployment must explicitly inject a self-hosted adapter. */
export const unavailable:Provider=async()=>{throw new Error('unavailable');};
export function modelAdapter(infer:(input:Readonly<ShadowFeatures>,signal:AbortSignal)=>Promise<unknown>):Provider {
 return async(input,signal)=>{
 const value=await infer(input,signal);
 if(!value||typeof value!=='object')throw new Error('invalid_response');
 const p=value as Prediction;
 if(!['allow','escalate'].includes(p.label)||typeof p.confidence!=='number'||!Number.isFinite(p.confidence)||p.confidence<0||p.confidence>1)throw new Error('invalid_response');
 return {label:p.label,confidence:p.confidence};
 };
}

/** The most bytes a shadow endpoint may answer with; a prediction is a few dozen. */
export const SHADOW_RESPONSE_MAX_BYTES=4096;
/**
 * A self-hosted shadow model reached over HTTP. The operator names it in config
 * (`server.shadow.endpoint`); nothing is read from the environment and no credentials
 * are sent. The request carries only the redacted features. A missing endpoint means
 * unavailable, read on every call so a config reload takes effect.
 */
export function httpProvider(endpoint:()=>string|undefined):Provider{
 return modelAdapter(async(input,signal)=>{
 const url=endpoint();
 if(!url)throw new Error('unavailable');
 const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({features:input}),redirect:'error',signal});
 if(!response.ok)throw new Error('http_'+response.status);
 const text=await response.text();
 if(text.length>SHADOW_RESPONSE_MAX_BYTES)throw new Error('invalid_response');
 return JSON.parse(text) as unknown;
 });
}
