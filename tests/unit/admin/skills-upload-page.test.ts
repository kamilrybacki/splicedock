import { describe, expect, it } from 'vitest';
import { renderSkillsPage } from '../../../src/services/admin/adapters/fastify/web/pages/skills.js';

const LIMITS = { maxFiles: 50, maxTotalBytes: 2_097_152 };

describe('skills page — upload panel', () => {
  it('renders no upload form or script when upload is not enabled', () => {
    const html = renderSkillsPage({});
    expect(html).not.toContain('webkitdirectory');
    expect(html).not.toContain('/admin/skills/upload');
    expect(html).not.toContain('skills-upload');
  });

  it('renders a folder picker, a replace checkbox and the limits when enabled', () => {
    const html = renderSkillsPage({ upload: LIMITS });
    expect(html).toContain('id="skills-upload-files"');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*webkitdirectory[^>]*multiple|<input[^>]*type="file"[^>]*multiple[^>]*webkitdirectory/);
    expect(html).toContain('id="skills-upload-replace"');
    expect(html).toContain('id="skills-upload-submit"');
    expect(html).toContain('data-max-files="50"');
    expect(html).toContain('data-max-bytes="2097152"');
    expect(html).toContain('2.0 MiB');
  });

  it('posts JSON to the upload endpoint with the CSRF header', () => {
    const html = renderSkillsPage({ upload: LIMITS });
    expect(html).toContain("fetch('/admin/skills/upload'");
    expect(html).toContain("'x-splicedock-csrf': '1'");
    expect(html).toContain("'content-type': 'application/json'");
  });

  it('strips the leading folder segment once and encodes in chunks without spreading', () => {
    const html = renderSkillsPage({ upload: LIMITS });
    expect(html).toContain('webkitRelativePath');
    expect(html).toContain('.slice(1)');
    expect(html).toContain('subarray');
    expect(html).not.toMatch(/fromCharCode\(\.\.\./);
  });

  it('writes server-provided text with textContent only', () => {
    const html = renderSkillsPage({ upload: LIMITS });
    const script = html.slice(html.indexOf('skills-upload-files'));
    expect(script).toContain('textContent');
    expect(script).not.toContain('innerHTML');
    expect(script).not.toContain('insertAdjacentHTML');
  });

  it('keeps the rescan button and catalog panels alongside the upload panel', () => {
    const html = renderSkillsPage({ upload: LIMITS });
    expect(html).toContain('id="skills-rescan"');
  });
});
