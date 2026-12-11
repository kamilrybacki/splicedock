import { describe, it, expect } from 'vitest';
import { renderSwipePage } from '../../../src/services/admin/adapters/fastify/web/pages/swipe.js';
import { renderConfigPage } from '../../../src/services/admin/adapters/fastify/web/pages/config.js';

describe('mobile layout markup', () => {
  it('swipe card keeps all review content in one scroll area with a details link', () => {
    const html = renderSwipePage();
    expect(html).toContain('.swipe-body');
    expect(html).toContain('overflow-y: auto');
    expect(html).toContain('/admin/approvals/');
    expect(html).toContain('full details');
  });

  it('profiles catalogue scrolls on its own and keeps the editor title element', () => {
    const html = renderConfigPage();
    expect(html).toContain('id="profiles-list"');
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('id="profile-editor-title"');
  });
});
