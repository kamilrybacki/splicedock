// Shared agent-authoring callout banner placed at the top of each Dockwatch
// authoring section (Custom Sources, MCP Guard, Skill Scan, Code Mode Judge).
// Documents the bundled `splicedock/dockwatch-authoring` skill and built-in
// `dockwatch__*` MCP tools with their safety invariants. Emits pure HTML only.

import { escapeHtml } from '../components.js';
import { btn, icon, tag } from '../ui.js';

export type DockwatchAuthoringSection = 'sources' | 'mcp-guard' | 'skill-scan' | 'codemode-judge';

interface BannerSpec {
  readonly badge: string;
  readonly headline: string;
  readonly summary: string;
  readonly tools?: readonly string[];
  readonly safety: string;
  readonly prompt: string;
}

const SKILL_URI = 'skill://splicedock/dockwatch-authoring/SKILL.md';

const SPECS: Record<DockwatchAuthoringSection, BannerSpec> = {
  sources: {
    badge: 'Agent skill + MCP',
    headline: 'Add threat sources with an agent',
    summary:
      'Use the bundled skill and MCP tools to validate, test, and propose new Static Datasets, APIs, or Feeds.',
    tools: [
      'dockwatch__list_sources',
      'dockwatch__validate_source',
      'dockwatch__test_source',
      'dockwatch__propose_source',
    ],
    safety:
      'New sources start in Audit mode only; changes to Review/Block sources are saved as inactive drafts.',
    prompt:
      'Load skill://splicedock/dockwatch-authoring/SKILL.md (and sources.md). Design, validate with dockwatch__validate_source, dry-run with dockwatch__test_source, and safely propose a new Dockwatch custom threat source using dockwatch__propose_source.',
  },
  'mcp-guard': {
    badge: 'Agent skill',
    headline: 'Draft MCP Guard rules with an agent',
    summary:
      'Generate regex rules and test payloads you can verify in the Payload Simulator before saving.',
    safety:
      'Agents only propose rules — changes apply when you click Save policy.',
    prompt:
      'Load skill://splicedock/dockwatch-authoring/SKILL.md (and policies.md). Draft a bounded custom MCP Guard rule with severity, regex pattern, and 2 positive + 2 negative test payloads for the Payload Simulator.',
  },
  'skill-scan': {
    badge: 'Agent skill',
    headline: 'Draft Skill Scan rules with an agent',
    summary:
      'Generate SKILL.md prompt-injection or secret-leak rules with sample test fixtures.',
    safety:
      'Changes apply only when you save here.',
    prompt:
      'Load skill://splicedock/dockwatch-authoring/SKILL.md (and policies.md). Draft a Skill Scan custom detection rule with bounded regex, severity, and positive/negative SKILL.md fixtures.',
  },
  'codemode-judge': {
    badge: 'Agent skill',
    headline: 'Draft Code Mode Judge criteria with an agent',
    summary:
      'Generate review criteria and limits for Code Mode execution.',
    safety:
      'Test new criteria in Observe mode before switching to Enforce.',
    prompt:
      'Load skill://splicedock/dockwatch-authoring/SKILL.md (and policies.md). Propose Code Mode Judge criteria and safe timeout/call limits for OBSERVE-first rollout.',
  },
};

export function renderDockwatchAuthoringBanner(section: DockwatchAuthoringSection): string {
  const spec = SPECS[section];
  const toolChips = spec.tools
    ? `<div class="mt-2 flex flex-wrap items-center gap-1.5"><span class="font-mono text-[10px] uppercase text-faint">MCP tools:</span>${spec.tools
        .map((t) => `<code class="border border-border-strong bg-background px-1.5 py-px font-mono text-[11px] text-foreground">${escapeHtml(t)}</code>`)
        .join('')}</div>`
    : '';

  return `<details data-dw-authoring-banner="${section}" class="group mb-4 rounded-xl border border-primary/35 bg-accent/25">
  <summary class="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 select-none transition-colors hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      ${tag('bundled', spec.badge)}
      <span class="truncate text-sm font-semibold text-foreground">${escapeHtml(spec.headline)}</span>
    </div>
    <span class="shrink-0 text-xs font-medium text-primary group-open:hidden">Details ▾</span>
    <span class="hidden shrink-0 text-xs font-medium text-muted-foreground group-open:inline">Hide ▴</span>
  </summary>
  <div class="border-t border-primary/20 px-3.5 py-3">
    <p class="text-[13.5px] leading-relaxed text-muted-foreground">${escapeHtml(spec.summary)}</p>
    <div class="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span class="text-faint">Skill:</span>
      <code class="break-all rounded-md border border-primary/35 bg-background px-2 py-0.5 font-mono text-xs text-primary">${escapeHtml(SKILL_URI)}</code>
    </div>
    ${toolChips}
    <div class="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p class="text-xs text-faint">${escapeHtml(spec.safety)}</p>
      <div class="shrink-0 self-end sm:self-auto">
        ${btn(`${icon('copy')} Copy agent prompt`, {
          variant: 'outline',
          compact: true,
          attrs: `data-dw-copy-prompt="${escapeHtml(spec.prompt)}"`,
        })}
      </div>
    </div>
  </div>
</details>`;
}
