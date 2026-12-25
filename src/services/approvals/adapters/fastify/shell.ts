import { randomBytes } from 'node:crypto';
import type { FastifyReply } from 'fastify';

export interface ConsentPage { html: string; nonce: string }

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/** Colours of the admin UI. The page loads nothing, so it uses the fonts of the system. */
const STYLE = `
:root{color-scheme:dark;--bg:oklch(.145 0 0);--fg:oklch(.94 0 0);--soft:oklch(.75 0 0);--line:oklch(.42 0 0);--main:oklch(.94 .075 100);--on-main:oklch(.15 0 0);--no:oklch(.77 .16 22)}
:root.light{color-scheme:light;--bg:oklch(.965 0 0);--fg:oklch(.17 0 0);--soft:oklch(.44 0 0);--line:oklch(.7 0 0);--main:oklch(.18 0 0);--on-main:oklch(.97 .05 100);--no:oklch(.52 .19 25)}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{box-sizing:border-box;max-width:44rem;margin:0 auto;padding:2rem 1rem}
h1{margin:0;font-size:1.5rem;line-height:1.25}
p{color:var(--soft)}
a{color:var(--fg)}
pre,code,dd{font-family:ui-monospace,monospace;overflow-wrap:anywhere}
pre{margin:1.5rem 0;padding:1rem;border:1px solid var(--line);border-radius:.5rem;white-space:pre-wrap;font-size:1.0625rem}
dl{margin:0}
dl div{display:grid;grid-template-columns:5.5rem 1fr;gap:.75rem;padding:.375rem 0}
dt{color:var(--soft)}
dd{margin:0}
label{display:block;margin:1.5rem 0 .375rem}
input,button{box-sizing:border-box;font:inherit;border:1px solid var(--line);border-radius:.5rem;padding:.75rem 1rem;background:none;color:var(--fg)}
input{width:100%}
button{cursor:pointer;font-weight:600}
button:disabled{cursor:default;opacity:.4}
#approve,#enroll{border-color:var(--main);background:var(--main);color:var(--on-main)}
#reject{border-color:var(--no);color:var(--no)}
:focus-visible{outline:2px solid var(--main);outline-offset:2px}
.act{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.5rem}
#approve{flex:1 1 14rem}
#status:not(:empty){color:var(--fg);overflow-wrap:anywhere}
`;

/** Helpers both pages need. The theme follows the choice made in the admin UI. The error of `send` has the
 *  code of a refusal. Without one, for example when a proxy gave up, nobody knows whether the gateway did
 *  what a request `decides`: the error is `unsure`. */
const SCRIPT = `
try{if(localStorage.getItem('sd-theme')==='light')document.documentElement.classList.add('light')}catch{}
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const at=id=>document.getElementById(id);
const show=text=>{at('status').textContent=text};
const send=async(url,body,decides)=>{
const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-splicedock-csrf':'1'},body:JSON.stringify(body||{})}).catch(()=>({status:0,json:async()=>({})}));
const answer=await r.json().catch(()=>({}));if(r.ok)return answer;
const {code,message}=answer.error??{};
throw Object.assign(Error(message??(r.status?'The gateway answered with HTTP '+r.status+'.':'The gateway did not answer.')),{refusal:code,unsure:decides&&!code&&(!r.status||r.status>499)})};
`;

/** A page of its own for a security key. `body` is trusted HTML and `script` runs after it. */
export function keyPage(title: string, body: string, script = ''): ConsentPage {
  const nonce = randomBytes(24).toString('base64');
  return { nonce, html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Splicedock</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>${title}</h1>
${body}
<p id="status" role="status"></p>
<p><a href="/admin/approvals">Open approvals</a></p>
</main>
<script nonce="${nonce}">${SCRIPT}${script}</script>
</body>
</html>` };
}

/** Everything is refused but this page's own style and script, and requests to the gateway. */
const contentPolicy = (nonce: string): string =>
  `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

export const sendPage = (reply: FastifyReply, page: ConsentPage): FastifyReply =>
  reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', contentPolicy(page.nonce)).type('text/html').send(page.html);
