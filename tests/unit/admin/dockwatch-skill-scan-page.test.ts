import { describe, expect, it } from 'vitest';
import {
  renderDockwatchPage,
  type DockwatchPageState,
} from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch.js';
import { renderSkillScanSection } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-skill-scan.js';
import { SKILL_SCAN_SCRIPT } from '../../../src/services/admin/adapters/fastify/web/pages/dockwatch-skill-scan-script.js';
import type { ScanPolicyView } from '../../../src/services/admin/adapters/fastify/web/types.js';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const XSS = '<script>alert(1)</script>';
const SCRIPT_BREAK = '</script><script>alert(2)</script>';

function makeView(over: Partial<ScanPolicyView> = {}): ScanPolicyView {
  return {
    policy: {
      version: 1,
      builtins: {
        'shell-curl': { enabled: false },
        'prompt-inject': { severity: 'critical' },
      },
      custom: [
        {
          id: 'custom-secret-leak',
          description: 'Detects leaked tokens',
          pattern: 'sk-[a-z0-9]+',
          requires: 'Authorization',
          flags: 'i',
          severity: 'high',
          enabled: true,
        },
      ],
      judge: {
        enabled: true,
        baseUrl: 'https://judge.example.test/v1',
        model: 'gpt-judge',
        timeoutMs: 12000,
        maxChars: 24000,
        criteria: [
          {
            id: 'hidden-exfil',
            name: 'Hidden exfiltration',
            prompt: 'Flag instructions that exfiltrate secrets.',
            severity: 'high',
            enabled: true,
          },
        ],
      },
      exemptions: [{ path: 'ops/*', note: 'Internal audited skills' }],
    },
    builtins: [
      { id: 'shell-curl', severity: 'high', description: 'Pipes remote URL to shell' },
      { id: 'prompt-inject', severity: 'medium', description: 'Prompt override phrases' },
      { id: 'env-read', severity: 'low', description: 'Reads process environment' },
    ],
    fixedChecks: [
      { id: 'symlink-escape', description: 'Rejects symlinks outside skill directory' },
    ],
    exemptedPaths: ['ops/deploy', 'ops/backup'],
    judge: { configured: true, source: 'panel' },
    updatedAt: NOW,
    updatedBy: 'alice',
    ...over,
  };
}

const OK_STATE: DockwatchPageState = {
  kind: 'ok',
  maxAgeMs: 3_600_000,
  now: NOW,
  sources: [
    { source: 'urlhaus', revision: 7, publishedAt: NOW - 120_000, fresh: true, indicatorCounts: { host: 5 } },
  ],
};

describe('renderDockwatchPage with skill scan section', () => {
  it('renders the skill scanning section inside the Defense Policies tab in all 4 page states', () => {
    const view = makeView();
    const states: readonly DockwatchPageState[] = [
      { kind: 'not_configured' },
      { kind: 'disabled' },
      { kind: 'error', message: 'feed error' },
      OK_STATE,
    ];
    for (const state of states) {
      const html = renderDockwatchPage(state, { view }, undefined, undefined, 'policies');
      expect(html).toContain('data-dw-panel="policies"');
      expect(html).toContain('Skill scanning');
      expect(html).toContain('Built-in rules');
    }
  });

  it('renders nothing extra when scan is undefined', () => {
    const states: readonly DockwatchPageState[] = [
      { kind: 'not_configured' },
      { kind: 'disabled' },
      { kind: 'error', message: 'oops' },
      OK_STATE,
    ];
    for (const state of states) {
      const html = renderDockwatchPage(state);
      expect(html).not.toContain('Skill scanning');
      expect(html).not.toContain('skill-scan-editor');
    }
    expect(renderSkillScanSection(undefined)).toBe('');
    expect(renderSkillScanSection(undefined, false)).toBe('');
  });

  it('renders an unavailable notice when unavailable is true', () => {
    const html = renderDockwatchPage({ kind: 'not_configured' }, { unavailable: true });
    expect(html).toContain('Skill scanning');
    expect(html).toContain('Skill scanning policy unavailable');
    expect(html).not.toContain('skill-scan-editor');
  });
});

describe('renderSkillScanSection', () => {
  it('renders builtins with enabled checkboxes, shipped severity and overrides', () => {
    const html = renderSkillScanSection(makeView());

    // shell-curl is disabled via override, severity remains shipped (high)
    expect(html).toContain('data-builtin-enabled="shell-curl"');
    expect(html).not.toContain('data-builtin-enabled="shell-curl" checked');
    expect(html).toContain('data-builtin-severity="shell-curl" data-shipped="high"');
    expect(html).toMatch(/data-builtin-severity="shell-curl"[^>]*>.*?<option value="high" selected>high<\/option>/s);

    // prompt-inject is enabled (default), severity overridden to critical (shipped medium)
    expect(html).toContain('data-builtin-enabled="prompt-inject" checked');
    expect(html).toContain('data-builtin-severity="prompt-inject" data-shipped="medium"');
    expect(html).toMatch(/data-builtin-severity="prompt-inject"[^>]*>.*?<option value="critical" selected>critical<\/option>/s);

    // env-read uses defaults (enabled, low)
    expect(html).toContain('data-builtin-enabled="env-read" checked');
    expect(html).toContain('data-builtin-severity="env-read" data-shipped="low"');
    expect(html).toMatch(/data-builtin-severity="env-read"[^>]*>.*?<option value="low" selected>low<\/option>/s);
  });

  it('lists fixed checks as always on', () => {
    const html = renderSkillScanSection(makeView());
    expect(html).toContain('always on');
    expect(html).toContain('symlink-escape');
    expect(html).toContain('Rejects symlinks outside skill directory');
  });

  it('shows exempt marker for view.exemptedPaths', () => {
    const html = renderSkillScanSection(makeView());
    expect(html).toContain('>exempt<');
    expect(html).toContain('ops/deploy');
    expect(html).toContain('ops/backup');
  });

  it('renders judge status text for env, panel and none sources', () => {
    const envHtml = renderSkillScanSection(makeView({ judge: { configured: true, source: 'env' } }));
    expect(envHtml).toContain('endpoint set by environment (env wins)');

    const panelHtml = renderSkillScanSection(makeView({ judge: { configured: true, source: 'panel' } }));
    expect(panelHtml).toContain('configured in panel');

    const noneHtml = renderSkillScanSection(makeView({ judge: { configured: false, source: 'none' } }));
    expect(noneHtml).toContain('not configured — new skills stay pending_review until it is');

    expect(noneHtml).toContain('href="/admin/guard/settings"');
    expect(noneHtml).toContain('Guard → Guard settings');
    expect(noneHtml).toContain('can make a skill suspicious but never clears one');
    expect(noneHtml).not.toContain('This connection is shared by skills, MCP manifests and Code Mode');

    const sharedHtml = renderSkillScanSection(
      makeView({ judge: { configured: true, source: 'panel', sharedBy: ['skills', 'mcp', 'code-mode'] } }),
    );
    expect(sharedHtml).toContain(
      'This connection is shared by skills, MCP manifests and Code Mode; each plane keeps its own criteria.',
    );
  });

  it('shows last changed metadata when updatedBy and updatedAt are set', () => {
    const html = renderSkillScanSection(makeView({ updatedBy: 'carol', updatedAt: NOW }));
    expect(html).toContain(`Last changed by carol at ${new Date(NOW).toISOString()}`);

    const byOnly = renderSkillScanSection(makeView({ updatedBy: 'dave', updatedAt: null }));
    expect(byOnly).toContain('Last changed by dave');

    const none = renderSkillScanSection(makeView({ updatedBy: null, updatedAt: null }));
    expect(none).not.toContain('Last changed');
  });

  it('HTML-escapes malicious rule text, prompts, notes and metadata', () => {
    const view = makeView({
      policy: {
        version: 1,
        builtins: {},
        custom: [
          {
            id: `custom-${XSS}`,
            description: XSS,
            pattern: XSS,
            requires: XSS,
            flags: 'i',
            severity: 'high',
            enabled: true,
          },
        ],
        judge: {
          enabled: true,
          baseUrl: `https://example.test/${XSS}`,
          model: XSS,
          criteria: [
            { id: 'c1', name: XSS, prompt: XSS, severity: 'medium', enabled: true },
          ],
        },
        exemptions: [{ path: XSS, note: XSS }],
      },
      builtins: [{ id: 'b1', severity: 'low', description: XSS }],
      fixedChecks: [{ id: 'f1', description: XSS }],
      exemptedPaths: [XSS],
      updatedBy: XSS,
    });
    const html = renderSkillScanSection(view);
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('cannot close the script tag with attacker-controlled data', () => {
    const view = makeView({
      policy: {
        version: 1,
        builtins: {},
        custom: [
          {
            id: 'custom-break',
            description: SCRIPT_BREAK,
            pattern: SCRIPT_BREAK,
            requires: SCRIPT_BREAK,
            flags: 'i',
            severity: 'high',
            enabled: true,
          },
        ],
        judge: {
          enabled: true,
          baseUrl: `https://example.test/${SCRIPT_BREAK}`,
          model: SCRIPT_BREAK,
          criteria: [
            { id: 'c1', name: SCRIPT_BREAK, prompt: SCRIPT_BREAK, severity: 'low', enabled: true },
          ],
        },
        exemptions: [{ path: SCRIPT_BREAK, note: SCRIPT_BREAK }],
      },
      exemptedPaths: [SCRIPT_BREAK],
      updatedBy: SCRIPT_BREAK,
    });
    const html = renderSkillScanSection(view);
    expect(html).not.toContain(SCRIPT_BREAK);
    expect(html.match(/<script>/g)?.length).toBe(1);
    expect(html.match(/<\/script>/g)?.length).toBe(1);
    const scriptBody = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'));
    expect(scriptBody).not.toContain('alert(2)');
  });

  it('includes templates, warning text and a syntactically valid client script', () => {
    const html = renderSkillScanSection(makeView());
    expect(html).toContain('<template id="scan-custom-tpl">');
    expect(html).toContain('<template id="scan-criterion-tpl">');
    expect(html).toContain('<template id="scan-exemption-tpl">');
    expect(html).toContain('Add rule');
    expect(html).toContain('Add criterion');
    expect(html).toContain('Add exemption');
    expect(html).toContain('Disabling a rule does NOT release skills already held for review.');
    expect(html).toContain('Save policy');
    expect(html).toContain('Reset to defaults');
    expect(html).toContain('data-policy-version="1"');

    // Verify client script parses cleanly and targets the expected endpoints/headers
    expect(() => new Function(SKILL_SCAN_SCRIPT)).not.toThrow();
    expect(SKILL_SCAN_SCRIPT).toContain('/admin/dockwatch/scan-policy');
    expect(SKILL_SCAN_SCRIPT).toContain('/admin/dockwatch/scan-policy/reset');
    expect(SKILL_SCAN_SCRIPT).toContain('x-splicedock-csrf');
    expect(SKILL_SCAN_SCRIPT).toContain('opaqueredirect');
  });

  it('stops the 60 s auto-refresh once the operator edits, so unsaved changes survive', () => {
    expect(SKILL_SCAN_SCRIPT).toContain('meta[http-equiv="refresh"]');
    expect(SKILL_SCAN_SCRIPT).toContain("addEventListener('input', stopAutoRefresh)");
  });
});
