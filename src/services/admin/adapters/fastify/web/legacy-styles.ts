// Scoped bridge for pre-redesign views (metrics page, metric dialogs). They
// use the old --fg/--surface/--accent tokens; inside .legacy-ui those names map
// onto the redesign theme, so nothing leaks into the Tailwind pages.

export const LEGACY_STYLES = `
.legacy-ui {
  --bg: var(--background);
  --surface: var(--card);
  --surface-2: var(--secondary);
  --fg: var(--foreground);
  --fg-muted: var(--muted-foreground);
  --accent: var(--primary);
  --accent-soft: color-mix(in oklch, var(--primary) 15%, transparent);
  --danger: var(--destructive);
  --warn: var(--warning);
  --gap: 1rem;
  --gap-sm: 0.5rem;
  --fz: 0.9375rem;
  --fz-sm: 0.8125rem;
  --font: var(--font-mono);
  --sans: var(--font-sans);
}
/* Metrics page */
.legacy-ui .metrics-table { width: 100%; border-collapse: collapse; }
.legacy-ui .metrics-table th { text-align: left; padding: 0.625rem 0.75rem; border-bottom: 1px solid var(--border-strong); color: var(--fg-muted); font-weight: normal; font-size: var(--fz-sm); }
.legacy-ui .metrics-table td { padding: 0.625rem 0.75rem; border-bottom: 1px solid var(--border); font-size: var(--fz-sm); }
.legacy-ui .metrics-table a { color: var(--accent); text-decoration: none; }
.legacy-ui .metrics-table a:hover { text-decoration: underline; }
.legacy-ui .metrics-table { min-width: 40rem; }
.legacy-ui .metrics-scope { margin: 0 0 var(--gap); color: var(--fg-muted); font-size: var(--fz-sm); }
.legacy-ui .metrics-scope time { white-space: nowrap; }
.legacy-ui .kpi-strip .kpi-primary .kpi-value { font-size: 2rem; }
.legacy-ui .kpi-strip .kpi-primary { grid-column: span 2; }
@media (max-width: 440px) { .legacy-ui .kpi-strip .kpi-primary { grid-column: 1 / -1; } }
.legacy-ui .metrics-actions { margin: 0 0 var(--gap); }
.legacy-ui .metrics-details { margin-top: var(--gap); }
.legacy-ui .metrics-details > summary { cursor: pointer; color: var(--fg-muted); }
.legacy-ui .empty-state { color: var(--fg-muted); font-style: italic; }

/* Responsive tables: scroll sideways instead of breaking numbers and headers apart */
.legacy-ui .table-scroll { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
.legacy-ui td.num, th.num, .nowrap { white-space: nowrap; overflow-wrap: normal; word-break: normal; }
.legacy-ui td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.legacy-ui th { white-space: nowrap; overflow-wrap: normal; }
.legacy-ui .spark { white-space: nowrap; overflow-wrap: normal; }
.legacy-ui td.spark-cell { white-space: nowrap; overflow-wrap: normal; min-width: 8rem; }

/* Deny-by-rule bars (HTML list, wraps on phones) */
.legacy-ui .rule-bars { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--gap-sm); }
.legacy-ui .rule-bars li { min-width: 0; }
.legacy-ui .rule-bars .rule-head { display: flex; gap: var(--gap-sm); align-items: baseline; justify-content: space-between; }
.legacy-ui .rule-bars .rule-name { min-width: 0; overflow-wrap: anywhere; }
.legacy-ui .rule-bars .rule-count { flex: none; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.legacy-ui .rule-bars .rule-bar { display: block; height: 0.5rem; margin-top: 0.2rem; border-radius: 2px; background: var(--surface-2); }
.legacy-ui .rule-bars .rule-bar > span { display: block; height: 100%; border-radius: 2px; background: var(--accent); }
.legacy-ui .rule-bars-note { margin: var(--gap-sm) 0 0; color: var(--fg-muted); font-size: var(--fz-sm); }
`;
