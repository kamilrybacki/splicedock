import { describe, expect, it } from 'vitest';
import { renderSkillsPage } from '../../../src/services/admin/adapters/fastify/web/pages/skills.js';
import type { SkillsCatalog } from '../../../src/services/admin/adapters/fastify/web/types.js';

const XSS = '"><script>alert(1)</script>';

function catalog(path = 'alpha'): SkillsCatalog {
  return {
    enabled: true,
    pod: 'splicedock-0',
    lastRefreshedAt: Date.UTC(2026, 11, 12, 10, 0, 0),
    served: [{
      name: 'alpha', description: 'Alpha skill', path, uri: 'skill://alpha/SKILL.md',
      digest: `sha256:${'ab'.repeat(32)}`, fileCount: 3, totalBytes: 2048, profiles: ['workspace'],
    }],
    rejections: [],
  };
}

describe('skills page — contents viewer', () => {
  it('renders no contents shell or script when the port is absent', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).not.toContain('data-contents');
    expect(html).not.toContain('/admin/skills/files');
  });

  it('renders a lazy contents shell per served row when enabled', () => {
    const html = renderSkillsPage({ catalog: catalog(), contents: true });
    expect(html).toContain('data-contents data-skill-path="alpha"');
    expect(html).toContain('data-contents-files');
    expect(html).toContain('data-contents-view');
    expect(html).toContain('/admin/skills/files?path=');
    expect(html).toContain('/admin/skills/file?path=');
    expect(html).not.toContain('data-withdraw=');
  });

  it('escapes the skill path in the data attribute', () => {
    const html = renderSkillsPage({ catalog: catalog(XSS), contents: true });
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;');
  });

  it('writes fetched text with textContent only', () => {
    const html = renderSkillsPage({ catalog: catalog(), contents: true });
    const script = html.slice(html.indexOf("var NOTICE"));
    expect(script).toContain('textContent');
    expect(script).not.toContain('innerHTML');
    expect(script).not.toContain('insertAdjacentHTML');
  });

  it('shows the "more not shown" note and binary / too-large notices', () => {
    const html = renderSkillsPage({ catalog: catalog(), contents: true });
    expect(html).toContain('more not shown');
    expect(html).toContain('Binary file, not shown.');
    expect(html).toContain('File too large to show here.');
  });
});

describe('skills page — withdraw action', () => {
  it('renders no withdraw button or request when the port is absent', () => {
    const html = renderSkillsPage({ catalog: catalog(), contents: true });
    expect(html).not.toContain('data-withdraw');
    expect(html).not.toContain('/admin/skills/withdraw');
  });

  it('renders a confirm-guarded withdraw button that posts with the CSRF header', () => {
    const html = renderSkillsPage({ catalog: catalog(), withdraw: new Set(['alpha']) });
    expect(html).toContain('data-withdraw="alpha"');
    expect(html).toContain('window.confirm(');
    expect(html).toContain("fetch('/admin/skills/withdraw'");
    expect(html).toContain("'x-splicedock-csrf': '1'");
    expect(html).toContain("credentials: 'same-origin'");
  });

  it('offers no withdraw button for a skill outside the writable root', () => {
    const html = renderSkillsPage({ catalog: catalog('splicedock/alpha'), withdraw: new Set(['alpha']) });
    expect(html).not.toContain('data-withdraw=');
  });

  it('escapes the skill path in the withdraw attribute and adds no profile checkboxes', () => {
    const html = renderSkillsPage({ catalog: catalog(XSS), withdraw: new Set([XSS]) });
    expect(html).not.toContain(XSS);
    expect(html).not.toContain('type="checkbox"');
  });

  it('shows a fixed message on failure, never the response body', () => {
    const html = renderSkillsPage({ catalog: catalog(), withdraw: new Set(['alpha']) });
    expect(html).toContain("'Withdraw failed (' + res.status + ')'");
    expect(html).not.toMatch(/res\.text\(\)|innerHTML/);
  });
});
