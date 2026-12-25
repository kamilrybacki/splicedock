// "What runs in the sandbox" panel for step 3 of the Dockwatch → Sources wizard (ADR 0018).
// Rendered from sandbox-catalog.ts, the same lists the editor's lint and the anti-drift test
// use, so the panel cannot claim a global the sandbox does not have. Static text only.

import {
  SANDBOX_ADDITIONS,
  SANDBOX_BUILTINS,
  SANDBOX_HELPERS,
  SANDBOX_LIMITS,
  SANDBOX_MISSING,
  SANDBOX_NONDETERMINISTIC,
} from '../../../../../dockwatch-sources/sandbox-catalog.js';
import { MAX_INDICATORS_PER_ROW } from '../../../../../dockwatch-sources/source-rules.js';
import { escapeHtml } from '../components.js';
import { icon } from '../ui.js';

const HEADING = 'mb-1 font-medium text-foreground';

function codeList(names: readonly string[], cls: string): string {
  return names.map(n => `<code class="${cls}">${escapeHtml(n)}</code>`).join(' ');
}

function kib(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${bytes / (1024 * 1024)} MiB` : `${bytes / 1024} KiB`;
}

export function renderSandboxHelp(): string {
  const builtins = SANDBOX_BUILTINS.filter(n => !/Error$|Array$/.test(n) || n === 'Array');
  return `<details id="dw-wiz-sandbox-help" class="rounded-xl border border-border bg-background p-3 text-xs">
  <summary class="flex cursor-pointer items-center gap-2 font-medium text-muted-foreground">
    ${icon('shield', 'size-3.5 shrink-0 text-primary')}
    What runs in the sandbox
    <span class="font-normal text-faint">— pure ECMAScript, no I/O; the editor underlines anything that will not work</span>
  </summary>
  <div class="mt-3 grid gap-3 leading-relaxed text-muted-foreground lg:grid-cols-2">
    <div>
      <p class="${HEADING}">Available</p>
      <p>Standard JavaScript (ES2020+): ${codeList(builtins, 'text-primary')}, the typed arrays and every <code>*Error</code> class.</p>
      <p class="mt-1">Added by the sandbox: ${codeList(SANDBOX_ADDITIONS, 'text-primary')}
        (<code>URL</code> properties are read-only and hosts must be ASCII; <code>TextEncoder</code>/<code>TextDecoder</code>
        are UTF-8 only; <code>console</code> is accepted but its output goes nowhere).</p>
    </div>
    <div>
      <p class="${HEADING}">Not available</p>
      <p>${codeList(SANDBOX_MISSING, 'text-destructive')} — no network, files or timers.
        <code>import</code> and <code>require</code> do not work. Validate and Save refuse code that uses them.</p>
      <p class="mt-1"><code>async</code>/<code>await</code> and Promises do not work: the job queue never runs,
        so return the value directly.</p>
    </div>
    <div>
      <p class="${HEADING}">Keep it deterministic</p>
      <p>${codeList(SANDBOX_NONDETERMINISTIC, 'text-warning')} run, but give a different answer each time, so the same
        feed can map differently between refreshes. Take times and ids from the row.</p>
      <p class="mt-1">Top-level variables survive between rows until the sandbox is rebuilt (after a throw or a
        timeout). Do not keep state in them.</p>
    </div>
    <div class="lg:col-span-2">
      <p class="${HEADING}">Helpers</p>
      <p>The global <code>dw</code> covers what processors keep rewriting. Results match the gateway's own
        host and package checks, and no helper throws on bad input.</p>
      <ul class="mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
        ${SANDBOX_HELPERS.map(h => `<li><code class="text-primary">${escapeHtml(h.signature)}</code> — ${escapeHtml(h.description)}</li>`).join('\n        ')}
      </ul>
      <p class="mt-1">For example: <code>const h = dw.host(row.url); return h ? [{ kind: 'host', value: h, label: 'malicious' }] : [];</code></p>
    </div>
    <div>
      <p class="${HEADING}">Limits</p>
      <p>${SANDBOX_LIMITS.perRecordMs} ms per row, ${SANDBOX_LIMITS.totalMs / 1000} s in total per run,
        ${kib(SANDBOX_LIMITS.memoryBytes)} memory, ${kib(SANDBOX_LIMITS.maxRecordBytes)} per row,
        ${kib(SANDBOX_LIMITS.maxResultBytes)} and ${MAX_INDICATORS_PER_ROW} indicators per result.
        A row that throws or runs out of time is skipped. A script that breaks the sandbox itself, for example with
        JSON nested thousands of levels deep, ends the run, and the last snapshot stays.</p>
    </div>
  </div>
</details>`;
}
