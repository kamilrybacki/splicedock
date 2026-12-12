// Overview "Skills" KPI + panel. Kept apart from overview.ts so that page stays
// focused on gateway traffic. All figures are 24h read counts of SKILL.md,
// aggregated across replicas by the usage recorder.

import { escapeHtml } from '../components.js';
import { kpi, panel, panelLink } from '../ui.js';
import type { SkillUsageView } from '../types.js';

export interface OverviewSkills {
  /** Skills this pod serves. */
  served: number;
  /** Reads per skill path; undefined when the usage lookup failed. */
  usage: ReadonlyMap<string, SkillUsageView> | undefined;
}

const TOP_SKILLS = 5;

function fmt(n: number): string {
  return n.toLocaleString('en');
}

function totalReads(usage: ReadonlyMap<string, SkillUsageView>): number {
  let total = 0;
  for (const stat of usage.values()) total += stat.reads24h;
  return total;
}

function topSkills(usage: ReadonlyMap<string, SkillUsageView>): Array<[string, SkillUsageView]> {
  return [...usage.entries()]
    .filter(([, stat]) => stat.reads24h > 0)
    .sort(([an, a], [bn, b]) => b.reads24h - a.reads24h || b.lastRead - a.lastRead || an.localeCompare(bn))
    .slice(0, TOP_SKILLS);
}

export function skillsKpi(skills: OverviewSkills | null | undefined): string {
  if (!skills) return kpi({ label: 'Skill reads · 24h', value: '—', hint: 'skills not enabled' });
  if (skills.usage === undefined) {
    return kpi({ label: 'Skill reads · 24h', value: '—', hint: 'usage unavailable' });
  }
  return kpi({ label: 'Skill reads · 24h', value: fmt(totalReads(skills.usage)), hint: `${fmt(skills.served)} served` });
}

function row([skill, stat]: [string, SkillUsageView]): string {
  return `<li class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-1.5">
<span class="truncate font-mono text-sm">${escapeHtml(skill)}</span>
<span class="font-mono text-xs text-faint">${fmt(stat.reads24h)} ${stat.reads24h === 1 ? 'read' : 'reads'}</span>
</li>`;
}

function panelBody(skills: OverviewSkills | null | undefined): string {
  if (!skills) return '<p class="text-sm text-muted-foreground">Skills not enabled on this gateway.</p>';
  const served = `<p class="text-sm text-muted-foreground">${escapeHtml(fmt(skills.served))} served</p>`;
  if (skills.usage === undefined) {
    return `${served}<p class="mt-2 text-sm text-muted-foreground">Usage unavailable right now.</p>`;
  }
  const top = topSkills(skills.usage);
  if (top.length === 0) return `${served}<p class="mt-2 text-sm text-muted-foreground">No skill reads in the last 24h.</p>`;
  return `${served}<ul class="mt-2 divide-y divide-border">${top.map(row).join('')}</ul>`;
}

export function skillsPanel(skills: OverviewSkills | null | undefined): string {
  return panel({
    title: 'Skills · last 24h',
    action: panelLink('/admin/skills', 'All skills'),
    body: panelBody(skills),
  });
}
