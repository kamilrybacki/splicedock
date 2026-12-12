import { describe, expect, it } from 'vitest';
import { renderSkillsPage } from '../../../src/services/admin/adapters/fastify/web/pages/skills.js';
import type { SkillsCatalog } from '../../../src/services/admin/adapters/fastify/web/types.js';

const XSS = '<script>alert(1)</script>';
const APPROVAL = '11111111-2222-3333-4444-555555555555';
const DIGEST = `sha256:${'ab'.repeat(32)}`;

function catalog(over: Partial<SkillsCatalog> = {}): SkillsCatalog {
  return {
    enabled: true,
    pod: 'splicedock-0',
    lastRefreshedAt: Date.UTC(2026, 11, 11, 10, 30, 0),
    served: [
      {
        name: 'alpha',
        description: 'Alpha skill',
        path: 'alpha',
        uri: 'skill://alpha/SKILL.md',
        digest: DIGEST,
        fileCount: 3,
        totalBytes: 2048,
        profiles: ['workspace', 'ops'],
      },
    ],
    rejections: [],
    ...over,
  };
}

describe('renderSkillsPage', () => {
  it('lists served skills with description, path, short digest, size and profiles', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('alpha');
    expect(html).toContain('Alpha skill');
    expect(html).toContain(DIGEST.slice(0, 19));
    expect(html).not.toContain(DIGEST);
    expect(html).toContain('3');
    expect(html).toContain('workspace');
    expect(html).toContain('ops');
  });

  it('shows the last scan time, the pod as a hint and a this-pod-only note', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('splicedock-0');
    expect(html).toContain('2026-12-11');
    expect(html).toMatch(/this pod/i);
  });

  it('says so when nothing has been refreshed yet', () => {
    const html = renderSkillsPage({ catalog: catalog({ lastRefreshedAt: null }) });
    expect(html).toMatch(/never/i);
  });

  it('renders an empty state when no skills are served', () => {
    const html = renderSkillsPage({ catalog: catalog({ served: [] }) });
    expect(html).toMatch(/no skills are being served/i);
  });

  it('marks skills no profile can use', () => {
    const base = catalog().served[0];
    const html = renderSkillsPage({ catalog: catalog({ served: [{ ...base, profiles: [] }] }) });
    expect(html).toMatch(/no profile/i);
  });

  it('renders a degraded notice instead of throwing when the catalog is unavailable', () => {
    const html = renderSkillsPage({});
    expect(html).toMatch(/unavailable/i);
    expect(html).toContain('Rescan');
  });

  it('renders a disabled notice when skills are off', () => {
    const html = renderSkillsPage({ catalog: catalog({ enabled: false, served: [] }) });
    expect(html).toMatch(/disabled/i);
  });

  it('links pending reviews to their approval and lists findings', () => {
    const html = renderSkillsPage({
      catalog: catalog({
        rejections: [
          {
            path: 'beta',
            reason: 'pending_review',
            message: 'awaiting review',
            approvalId: APPROVAL,
            findings: [{ ruleId: 'prompt-injection', severity: 'high', file: 'SKILL.md', line: 4, excerpt: 'ignore previous' }],
          },
        ],
      }),
    });
    expect(html).toMatch(/pending review/i);
    expect(html).toContain(`href="/admin/approvals/${APPROVAL}"`);
    expect(html).toContain('prompt-injection');
    expect(html).toContain('SKILL.md');
  });

  it('shows pending reviews without an approval as plain text', () => {
    const html = renderSkillsPage({
      catalog: catalog({
        rejections: [{ path: 'beta', reason: 'pending_review', message: 'm', approvalId: null, findings: [] }],
      }),
    });
    expect(html).toContain('beta');
    expect(html).not.toContain('/admin/approvals/');
  });

  it('lists blocked and invalid skills with their reason and findings', () => {
    const html = renderSkillsPage({
      catalog: catalog({
        rejections: [
          {
            path: 'gamma',
            reason: 'blocked',
            message: 'blocked by scanner',
            approvalId: null,
            findings: [{ ruleId: 'exfil', severity: 'critical', file: 'run.sh', line: 1, excerpt: 'curl evil' }],
          },
          { path: 'delta', reason: 'invalid-frontmatter', message: 'bad yaml', approvalId: null, findings: [] },
        ],
      }),
    });
    expect(html).toMatch(/blocked/i);
    expect(html).toContain('gamma');
    expect(html).toContain('exfil');
    expect(html).toContain('delta');
    expect(html).toContain('invalid-frontmatter');
    expect(html).toContain('bad yaml');
  });

  it('escapes every untrusted string', () => {
    const html = renderSkillsPage({
      catalog: catalog({
        pod: `pod${XSS}`,
        served: [
          {
            name: `n${XSS}`,
            description: `d${XSS}`,
            path: `p${XSS}`,
            uri: `u${XSS}`,
            digest: `sha256:${XSS}`,
            fileCount: 1,
            totalBytes: 1,
            profiles: [`prof${XSS}`],
          },
        ],
        rejections: [
          {
            path: `r${XSS}`,
            reason: `why${XSS}`,
            message: `m${XSS}`,
            approvalId: `id"${XSS}`,
            findings: [{ ruleId: `rule${XSS}`, severity: `s${XSS}`, file: `f${XSS}`, line: 1, excerpt: `e${XSS}` }],
          },
          {
            path: `q${XSS}`,
            reason: 'pending_review',
            message: 'm',
            approvalId: `id"${XSS}`,
            findings: [],
          },
        ],
      }),
    });
    expect(html).not.toContain(XSS);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('wires a Rescan button that never shows response text', () => {
    const html = renderSkillsPage({ catalog: catalog() });
    expect(html).toContain('Rescan');
    expect(html).toContain('/admin/skills/refresh');
    expect(html).not.toContain('res.text()');
    expect(html).not.toContain('cApi');
  });
});
