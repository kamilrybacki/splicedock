// Add-tool wizard page (GET /admin/tools/new) in the redesign's wizard layout.
//
// Markup, ids and Alpine bindings are those of the `addToolForm` component in
// tools-add-assets.ts; only presentation differs. The form is static markup:
// operator input lives in Alpine state and is POSTed to /api/v1/tools or
// /api/v1/mcp-upstreams, so no user value is interpolated server-side.

import { ADD_TOOL_STYLES, ADD_TOOL_ALPINE } from './tools/add/assets.js';
import { FIELD, btnCls, icon, pageHead, panel } from '../ui.js';
import { renderToolAuthoringBanner } from './tool-authoring-banner.js';

const LBL = 'mb-1 block font-mono text-xs uppercase text-muted-foreground';
const HINT = 'text-xs text-faint';
const CODE = 'font-mono text-primary [overflow-wrap:anywhere]';
const CHIP = 'inline-flex items-center gap-1 border border-border-strong px-1.5 py-0.5 font-mono text-xs';
const GRID2 = 'grid gap-4 sm:grid-cols-2';
const FULL = 'sm:col-span-2';
const MONO = 'font-mono';
const OPTIONAL = 'mt-4 border border-border';
const OPTIONAL_SUMMARY = 'cursor-pointer px-3 py-2 font-mono text-xs uppercase text-muted-foreground';

function field(id: string, label: string, control: string, cls = '', attrs = ''): string {
  return `<div class="min-w-0${cls ? ` ${cls}` : ''}"${attrs ? ` ${attrs}` : ''}><label for="${id}" class="${LBL}">${label}</label>${control}</div>`;
}

function input(id: string, model: string, placeholder: string, extra = ''): string {
  return `<input id="${id}" x-model="${model}" placeholder="${placeholder}" class="${FIELD} ${MONO}"${extra ? ` ${extra}` : ''} />`;
}

function select(id: string, model: string, options: string): string {
  return `<select id="${id}" x-model="${model}" class="${FIELD}">${options}</select>`;
}

const AUTH_OPTIONS =
  '<option value="none">None</option><option value="bearer">Bearer token</option><option value="basic">Basic auth</option><option value="header">Custom header</option>';

function stepper(): string {
  return `<ol class="mb-6 grid grid-cols-4 gap-1" aria-label="Tool setup steps">
<template x-for="(label, index) in steps" :key="label">
<li :aria-current="step === index ? 'step' : null" :class="index < step ? 'border-primary text-primary' : index === step ? 'border-foreground text-foreground' : 'border-border text-faint'" class="border-t-2 pt-2 font-mono text-[11px] uppercase">
<span class="tabular-nums" x-text="'0' + (index + 1)"></span> <span class="hidden sm:inline" x-text="label"></span>
</li>
</template>
</ol>`;
}

function driverCard(value: string, iconHtml: string, title: string, blurb: string): string {
  return `<label class="flex min-w-0 cursor-pointer flex-col items-start gap-2 border border-border p-3 text-left transition-colors hover:border-border-strong has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:outline-2">
<input type="radio" name="tool-driver" value="${value}" x-model="type" class="sr-only" />
<span class="text-muted-foreground">${iconHtml}</span>
<span class="max-w-full font-bold">${title} <code class="ml-1 text-xs font-normal text-faint">${value}</code></span>
<span class="max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">${blurb}</span>
</label>`;
}

function driverStep(): string {
  return `<section x-show="step === 0" aria-labelledby="tool-driver-heading">
<h3 id="tool-driver-heading" tabindex="-1" class="mb-3 text-lg font-bold outline-none">Choose a driver</h3>
<div class="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-labelledby="tool-driver-heading">
${driverCard('http', icon('globe', 'size-6'), 'HTTP endpoint', 'Expose one operation from a web API.')}
${driverCard('cli', icon('terminal', 'size-6'), 'Fixed CLI command', 'Run a configured executable with an argument template.')}
${driverCard('mcp_proxy', icon('network', 'size-6'), 'MCP server', 'Proxy every tool of an upstream MCP server on an allowlisted host.')}
</div>
<p class="mt-3 ${HINT}">CLI passthrough is configured in the <a class="text-primary hover:underline" href="https://kamilrybacki.github.io/splicedock/tools.html#drivers">gateway YAML</a>.</p>
</section>`;
}

function detailsStep(): string {
  return `<section x-show="step === 1" aria-labelledby="tool-details-heading">
<h3 id="tool-details-heading" tabindex="-1" class="mb-3 text-lg font-bold outline-none">Name your tool</h3>
<div class="${GRID2}">
${field('new-tool-namespace', 'Namespace', input('new-tool-namespace', 'namespace', 'catalog'), '', `x-show="type !== 'mcp_proxy'"`)}
${field('new-tool-name', 'Name', input('new-tool-name', 'name', 'product'))}
${field('new-tool-description', 'Description', `<input id="new-tool-description" x-model="description" placeholder="Look up a product by SKU" class="${FIELD}" />`, FULL)}
</div>
<p class="mt-3 ${HINT}" x-show="type !== 'mcp_proxy'">MCP name <code class="${CODE}" x-text="toolId"></code></p>
<p class="mt-3 ${HINT}" x-show="type === 'mcp_proxy'">Upstream tools appear as <code class="${CODE}" x-text="(name.trim() || 'name') + '__<tool>'"></code></p>
</section>`;
}

function authFields(p: { token: string; user: string; pass: string; hname: string; hval: string; cond: string }): string {
  return `<template x-if="${p.cond}authType === 'bearer'"><div class="${FULL}">
<label for="${p.token}" class="${LBL}">Token reference</label><input id="${p.token}" x-model="authToken" placeholder="env:API_TOKEN" class="${FIELD} ${MONO}" />
</div></template>
<template x-if="${p.cond}authType === 'basic'"><div class="${GRID2} ${FULL}">
<div><label for="${p.user}" class="${LBL}">Username reference</label><input id="${p.user}" x-model="authUser" placeholder="env:API_USER" class="${FIELD} ${MONO}" /></div>
<div><label for="${p.pass}" class="${LBL}">Password reference</label><input id="${p.pass}" x-model="authPass" placeholder="env:API_PASSWORD" class="${FIELD} ${MONO}" /></div>
</div></template>
<template x-if="${p.cond}authType === 'header'"><div class="${GRID2} ${FULL}">
<div><label for="${p.hname}" class="${LBL}">Header name</label><input id="${p.hname}" x-model="authHeaderName" placeholder="X-Api-Key" class="${FIELD} ${MONO}" /></div>
<div><label for="${p.hval}" class="${LBL}">Header value reference</label><input id="${p.hval}" x-model="authHeaderValue" placeholder="env:API_KEY" class="${FIELD} ${MONO}" /></div>
</div></template>`;
}

function mcpConfig(): string {
  const auth = authFields({ token: 'new-tool-mcp-token', user: 'new-tool-mcp-user', pass: 'new-tool-mcp-pass', hname: 'new-tool-mcp-header-name', hval: 'new-tool-mcp-header-value', cond: "type === 'mcp_proxy' && " });
  return `<div class="${GRID2}" x-show="type === 'mcp_proxy'">
${field('new-tool-host', 'Host (service DNS)', input('new-tool-host', 'host', 'my-mcp.tools.svc.cluster.local'))}
${field('new-tool-port', 'Port', `<input id="new-tool-port" type="number" min="1" max="65535" x-model.number="port" class="${FIELD} ${MONO}" />`)}
${field('new-tool-transport', 'Transport', select('new-tool-transport', 'transport', '<option value="streamable_http">Streamable HTTP (/mcp)</option><option value="sse">SSE (/sse)</option>'))}
${field('new-tool-mcp-auth', 'Authentication', select('new-tool-mcp-auth', 'authType', AUTH_OPTIONS))}
${auth}
<p class="${HINT} ${FULL}">Host must match <code class="${CODE}">server.mcp_upstream_allowlist</code>. Tools are discovered automatically and refreshed every 10 minutes; add the resulting <code class="${CODE}">name__tool</code> ids to a profile to use them.</p>
</div>`;
}

function httpConfig(): string {
  const auth = authFields({ token: 'new-tool-token-ref', user: 'new-tool-user-ref', pass: 'new-tool-pass-ref', hname: 'new-tool-header-name', hval: 'new-tool-header-ref', cond: '' });
  return `<div class="${GRID2}" x-show="type === 'http'">
${field('new-tool-method', 'Method', select('new-tool-method', 'method', '<option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option>'))}
${field('new-tool-auth', 'Authentication', select('new-tool-auth', 'authType', AUTH_OPTIONS))}
${field('new-tool-url', 'Endpoint URL', input('new-tool-url', 'url', 'https://api.example.com/products/{sku}'), FULL)}
${auth}
<p class="${HINT} ${FULL}" x-show="authType !== 'none'">Use an <code class="${CODE}">env:</code> or <code class="${CODE}">vault:</code> reference for each credential.</p>
</div>`;
}

function chipList(listVar: string, itemVar: string, removeFn: string, aria: string): string {
  return `<div class="mt-2 flex flex-wrap gap-1.5"><template x-for="(${itemVar}, i) in ${listVar}" :key="i"><span class="${CHIP}"><span x-text="${itemVar}"></span><button type="button" @click="${removeFn}(i)" aria-label="${aria}" class="text-faint hover:text-destructive">${icon('x', 'size-3')}</button></span></template></div>`;
}

function addRow(id: string, model: string, enter: string, placeholder: string, label: string): string {
  return `<div class="flex gap-2"><input id="${id}" x-model="${model}" @keydown.enter.prevent="${enter}()" placeholder="${placeholder}" class="${FIELD} min-w-0 flex-1 ${MONO}" /><button type="button" @click="${enter}()" class="${btnCls('outline')} shrink-0">${icon('plus')}${label}</button></div>`;
}

function cliConfig(): string {
  return `<div class="${GRID2}" x-show="type === 'cli'">
${field('new-tool-command', 'Executable', input('new-tool-command', 'command', 'node'))}
${field('new-tool-timeout', 'Timeout (ms)', `<input id="new-tool-timeout" type="number" min="1000" max="300000" x-model.number="timeoutMs" class="${FIELD} ${MONO}" />`)}
<p class="${HINT} ${FULL}">The executable must be listed in <code class="${CODE}">server.cli_whitelist</code>.</p>
<div class="${FULL}">
<label for="new-tool-arg" class="${LBL}">Command arguments</label>
${addRow('new-tool-arg', 'argInput', 'addArg', '--version', 'Add argument')}
${chipList('args', 'arg', 'removeArg', 'Remove argument')}
</div>
</div>`;
}

function paramRow(): string {
  return `<template x-for="(param, index) in params" :key="param._id">
<div class="mb-2 grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_7rem_1fr_auto_auto]">
<label class="${LBL} mb-0">Parameter name <input x-model="param.name" placeholder="sku" class="${FIELD} mt-1 ${MONO}" /></label>
<label class="${LBL} mb-0" x-show="type === 'http'">Location <select x-model="param.in" class="${FIELD} mt-1"><option>query</option><option>path</option><option>body</option><option>header</option></select></label>
<label class="${LBL} mb-0">Default <input x-model="param.default" placeholder="Optional" class="${FIELD} mt-1 ${MONO}" /></label>
<label class="flex min-h-8 items-center gap-1.5 font-mono text-xs uppercase text-muted-foreground"><input type="checkbox" x-model="param.required" class="accent-primary" /> Required</label>
<button type="button" @click="removeParam(index)" aria-label="Remove parameter" class="${btnCls('ghost')}">${icon('trash2')}</button>
</div>
</template>`;
}

function optionalSettings(): string {
  return `<details class="${OPTIONAL}" x-show="type !== 'mcp_proxy'">
<summary class="${OPTIONAL_SUMMARY}">Parameters and optional settings</summary>
<div class="space-y-3 border-t border-border p-3">
<div x-show="type === 'cli'">
<label for="new-tool-env" class="${LBL}">Environment variables to pass through</label>
${addRow('new-tool-env', 'envInput', 'addEnv', 'ENV_NAME', 'Add variable')}
${chipList('envs', 'env', 'removeEnv', 'Remove variable')}
</div>
<p class="${HINT}">Parameters are inputs the MCP client can provide when it calls this tool.</p>
${paramRow()}
<button type="button" @click="addParam()" class="${btnCls('outline')}">${icon('plus')}Add parameter</button>
</div>
</details>`;
}

function configStep(): string {
  const title = `x-text="type === 'http' ? 'Configure the endpoint' : type === 'mcp_proxy' ? 'Configure the MCP server' : 'Configure the command'"`;
  return `<section x-show="step === 2" aria-labelledby="tool-config-heading">
<h3 id="tool-config-heading" tabindex="-1" class="mb-3 text-lg font-bold outline-none" ${title}></h3>
${mcpConfig()}
${httpConfig()}
${cliConfig()}
${optionalSettings()}
</section>`;
}

function reviewRow(dt: string, dd: string): string {
  return dt + dd;
}

function reviewStep(): string {
  const driver = `x-text="type === 'http' ? 'HTTP endpoint' : type === 'mcp_proxy' ? 'MCP server' : 'Fixed CLI command'"`;
  const target = `x-text="type === 'http' ? method + ' ' + url.trim() : type === 'mcp_proxy' ? host.trim() + ':' + port + ' (' + transport + ')' : [command.trim(), ...args].join(' ')"`;
  const DT = 'font-mono text-xs uppercase text-faint';
  const DD = 'min-w-0 break-all';
  const rows = [
    reviewRow(`<dt class="${DT}">MCP name</dt>`, `<dd class="${DD}"><code class="${CODE}" x-text="toolId"></code></dd>`),
    reviewRow(`<dt class="${DT}">Driver</dt>`, `<dd class="${DD}" ${driver}></dd>`),
    reviewRow(`<dt class="${DT}">Description</dt>`, `<dd class="${DD}" x-text="description.trim()"></dd>`),
    reviewRow(
      `<dt class="${DT}" x-text="type === 'http' ? 'Endpoint' : type === 'mcp_proxy' ? 'Server' : 'Command'"></dt>`,
      `<dd class="${DD}"><code class="${MONO}" ${target}></code></dd>`,
    ),
    reviewRow(`<dt class="${DT}" x-show="type !== 'mcp_proxy'">Parameters</dt>`, `<dd class="${DD}" x-show="type !== 'mcp_proxy'" x-text="params.length"></dd>`),
  ].join('\n');
  return `<section x-show="step === 3" aria-labelledby="tool-review-heading">
<h3 id="tool-review-heading" tabindex="-1" class="mb-3 text-lg font-bold outline-none">Review and save</h3>
<dl class="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
${rows}
</dl>
<details class="${OPTIONAL}"><summary class="${OPTIONAL_SUMMARY}">View configuration JSON</summary><pre class="max-h-72 overflow-auto border-t border-border bg-background p-3 font-mono text-xs" x-text="step === 3 ? JSON.stringify(_buildConfig(), null, 2) : ''"></pre></details>
<p class="mt-3 ${HINT}">Add <code class="${CODE}" x-text="type === 'mcp_proxy' ? name.trim() + '__*' : toolId"></code> to a client’s <a class="text-primary hover:underline" href="/admin/config">profile</a> so it can use this tool.</p>
</section>`;
}

function actions(): string {
  return `<p class="mt-4 break-words border border-destructive/50 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive" role="alert" x-show="formError" x-text="formError"></p>
<div class="mt-6 flex items-center justify-between border-t border-border pt-4">
<button type="button" @click="back()" x-show="step > 0" :disabled="busy" class="${btnCls('ghost')}">Back</button>
<span x-show="step === 0"></span>
<button type="submit" :disabled="busy" class="${btnCls('primary')}" x-text="step === 3 ? (busy ? 'Saving…' : 'Save tool') : 'Continue'"></button>
</div>`;
}

function wizardPanel(): string {
  const body = `<noscript><p class="text-sm text-muted-foreground">Enable JavaScript to use the tool setup wizard.</p></noscript>
<form class="tool-wizard" novalidate x-cloak @submit.prevent="advance()">
${driverStep()}
${detailsStep()}
${configStep()}
${reviewStep()}
${actions()}
</form>`;
  return panel({ title: '<span x-text="steps[step]">Driver</span>', body });
}

function runtimeToolsPanel(): string {
  const body = `<p role="status" class="mb-2 break-words font-mono text-xs text-success empty:hidden" :class="{ 'text-destructive': msgError }" x-text="msg"></p>
<template x-if="runtimeTools.length === 0"><p class="text-sm text-muted-foreground">No runtime tools yet.</p></template>
<div class="overflow-x-auto" x-show="runtimeTools.length > 0">
<table class="w-full text-xs">
<thead class="text-left font-mono uppercase text-faint"><tr class="border-b border-border-strong"><th class="py-2 pr-3 font-normal">Name</th><th class="pr-3 font-normal">Driver</th><th class="text-right font-normal">Actions</th></tr></thead>
<tbody>
<template x-for="tool in runtimeTools" :key="tool.id">
<tr class="border-b border-border hover:bg-secondary"><td class="py-2 pr-3 font-mono text-sm" x-text="tool.id"></td><td class="pr-3 font-mono" x-text="tool.driver"></td><td class="text-right"><button type="button" class="${btnCls('danger')}" @click="removeTool(tool.id)">${icon('trash2')}Delete</button></td></tr>
</template>
</tbody>
</table>
</div>`;
  return `<div x-cloak>${panel({ title: 'Runtime tools', body })}</div>`;
}

function summaryRow(label: string, valueHtml: string): string {
  return `<div class="grid grid-cols-[6rem_minmax(0,1fr)] gap-2"><dt class="font-mono uppercase text-faint">${label}</dt><dd class="break-all font-mono">${valueHtml}</dd></div>`;
}

function summaryPanel(): string {
  const body = `<dl class="space-y-2 text-xs" x-cloak>
${summaryRow('Driver', `<span x-text="type || '—'"></span>`)}
${summaryRow('Config name', `<span x-text="name.trim() || '—'"></span>`)}
${summaryRow('Exposed as', `<span x-text="name.trim() ? (type === 'mcp_proxy' ? name.trim() + '__*' : toolId) : '—'"></span>`)}
</dl>`;
  return panel({ title: 'Summary', body });
}

function tipPanel(): string {
  return panel({
    title: 'Tip',
    body: '<p class="text-xs text-muted-foreground">After saving, add the exposed name to a profile in Config, connect with that profile’s token and call it from your MCP client.</p>',
  });
}

function proposalBanner(): string {
  return `<div x-cloak x-show="proposalId" class="mb-4 rounded-xl border border-warning/50 bg-warning/10 p-3.5 text-sm">
<div class="flex flex-wrap items-center justify-between gap-2">
  <div class="font-semibold text-foreground">Reviewing agent proposal: <code class="font-mono text-primary" x-text="proposalToolId || proposalId"></code></div>
  <span class="font-mono text-xs text-muted-foreground" x-text="proposalBy ? 'by ' + proposalBy : ''"></span>
</div>
<p class="mt-1 text-xs text-muted-foreground" x-show="proposalRationale" x-text="proposalRationale"></p>
<p class="mt-1.5 text-xs font-medium text-warning" x-show="proposalAuthHint">Credential required (<span x-text="authType"></span>): <span x-text="proposalAuthHint"></span>. Enter your env: or vault: reference below before saving.</p>
<p class="mt-1 text-xs text-warning" x-show="proposalMatchingProfiles.length > 0">Auto-matching profiles on save: <span class="font-mono" x-text="proposalMatchingProfiles.join(', ')"></span></p>
</div>`;
}

export function renderToolNewPage(): string {
  return `<style>${ADD_TOOL_STYLES}</style>
<a href="/admin/tools" class="mb-3 inline-flex items-center gap-1 font-mono text-xs uppercase text-faint hover:text-foreground">${icon('chevronLeft')}Tools</a>
${pageHead('Add a tool', 'Four short steps. Tools are saved to the gateway and can be added to a profile afterwards.')}
${renderToolAuthoringBanner()}
<div x-data="addToolForm">
${proposalBanner()}
${stepper()}
<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
<div class="min-w-0 space-y-4">
${wizardPanel()}
${runtimeToolsPanel()}
</div>
<aside class="space-y-4">
${summaryPanel()}
${tipPanel()}
</aside>
</div>
</div>
<script>${ADD_TOOL_ALPINE}</script>`;
}
