import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { renderApprovalsPage } from '../../../src/services/admin/adapters/fastify/web/pages/approvals.js';

// Not a real key: 65 bytes, like a VAPID public key, whose base64url form has both "-" and "_".
const VAPID_KEY = Buffer.from(Array.from({ length: 65 }, (_, i) => 255 - i)).toString('base64url');
const SUBSCRIPTION = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p256dh-placeholder', auth: 'auth-placeholder' } };
const subscription = { toJSON: () => SUBSCRIPTION };

const pendingRow = {
  id: 'a', tool: 'kubectl', argv: ['get'], rule: 'approval_subcommand_paths',
  matched: null, status: 'pending' as const, requested_at: 1, expires_at: 2, cwd: null,
};

/** The opt-in script exactly as the approvals page ships it. */
function optInScript(): string {
  const html = renderApprovalsPage({ rows: [], activeTab: 'pending' });
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '').find((s) => s.includes('/api/v1/push/subscribe'));
  if (script === undefined) throw new Error('the approvals page has no push opt-in script');
  return script;
}

interface BrowserOptions {
  /** Browser APIs this browser lacks. */
  readonly without?: ReadonlyArray<'serviceWorker' | 'PushManager' | 'Notification'>;
  readonly permission?: 'default' | 'granted' | 'denied';
  /** Answer to the permission prompt. */
  readonly answer?: 'default' | 'granted' | 'denied';
  readonly existing?: typeof subscription;
  readonly keyResponse?: () => Promise<unknown>;
  readonly subscribeOk?: boolean;
  readonly subscribe?: () => Promise<unknown>;
}

/** Runs the page's script in a fake browser and waits for it to settle. */
async function openPage(opts: BrowserOptions = {}) {
  const lacks = (api: 'serviceWorker' | 'PushManager' | 'Notification'): boolean => opts.without?.includes(api) ?? false;
  let onClick: (() => Promise<void>) | undefined;
  const button = { hidden: false, disabled: false, addEventListener: (_type: string, fn: () => Promise<void>) => { onClick = fn; } };
  const status = { textContent: '' };
  const box = { hidden: true, querySelector: (sel: string) => (sel === '[data-q-push-enable]' ? button : status) };

  const register = vi.fn(async () => undefined);
  const subscribe = vi.fn(opts.subscribe ?? (async (_options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => subscription));
  const pushManager = { getSubscription: async () => opts.existing ?? null, subscribe };
  const requestPermission = vi.fn(async () => opts.answer ?? 'granted');
  const Notification = { permission: opts.permission ?? 'default', requestPermission };
  const fetch = vi.fn(async (url: string, _init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    if (url === '/api/v1/push/subscribe') return { ok: opts.subscribeOk ?? true };
    return opts.keyResponse ? await opts.keyResponse() : { status: 200, json: async () => ({ publicKey: VAPID_KEY }) };
  });

  runInNewContext(optInScript(), {
    navigator: lacks('serviceWorker') ? {} : { serviceWorker: { register, ready: Promise.resolve({ pushManager }) } },
    window: { ...(lacks('PushManager') ? {} : { PushManager: class {} }), ...(lacks('Notification') ? {} : { Notification }) },
    document: { querySelector: () => box },
    Notification, fetch, atob, Uint8Array,
  });
  const settle = async (): Promise<void> => { await new Promise((resolve) => setImmediate(resolve)); };
  await settle();
  return {
    box, button, status, register, subscribe, requestPermission,
    posted: () => fetch.mock.calls.filter(([url]) => url === '/api/v1/push/subscribe').map(([, init]) => init),
    tapEnable: async () => { await onClick?.(); },
  };
}

describe('approvals page: push opt-in markup', () => {
  it.each([['an empty queue', []], ['a waiting request', [pendingRow]]])('is on the pending queue with %s, hidden until the script allows it', (_name, rows) => {
    const html = renderApprovalsPage({ rows, activeTab: 'pending' });
    expect(html).toMatch(/<div [^>]*data-q-push hidden>/);
    expect(html).toContain('Enable notifications');
  });

  it('is not on the history tabs', () => {
    expect(renderApprovalsPage({ rows: [], activeTab: 'approved' })).not.toContain('data-q-push');
  });
});

describe('approvals page: push opt-in behaviour', () => {
  it('registers the service worker and offers the button without prompting', async () => {
    const page = await openPage();
    expect(page.register).toHaveBeenCalledWith('/admin/sw.js', { scope: '/admin/' });
    expect(page.box.hidden).toBe(false);
    expect(page.requestPermission).not.toHaveBeenCalled();
    expect(page.posted()).toEqual([]);
  });

  it.each<[string, BrowserOptions]>([
    ['has no service workers', { without: ['serviceWorker'] }],
    ['has no push support', { without: ['PushManager'] }],
    ['has no notifications', { without: ['Notification'] }],
    ['gets a 404 because push is not configured', { keyResponse: async () => ({ status: 404, json: async () => ({ error: { code: 'push_disabled' } }) }) }],
    ['gets an empty key', { keyResponse: async () => ({ status: 200, json: async () => ({ publicKey: '' }) }) }],
    ['cannot reach the gateway', { keyResponse: async () => { throw new TypeError('offline'); } }],
  ])('keeps the button hidden when the browser %s', async (_name, opts) => {
    expect((await openPage(opts)).box.hidden).toBe(true);
  });

  it('subscribes with the server key and stores the subscription with the CSRF header', async () => {
    const page = await openPage();
    await page.tapEnable();
    expect(page.subscribe).toHaveBeenCalledTimes(1);
    const options = page.subscribe.mock.calls[0]?.[0];
    expect(options?.userVisibleOnly).toBe(true);
    expect(Buffer.from(options?.applicationServerKey ?? []).toString('base64url')).toBe(VAPID_KEY);
    const [sent] = page.posted();
    expect(sent?.method).toBe('POST');
    expect(sent?.headers?.['x-splicedock-csrf']).toBe('1');
    expect(JSON.parse(sent?.body ?? '')).toEqual(SUBSCRIPTION);
    expect(page.button.hidden).toBe(true);
    expect(page.status.textContent).toBe('Notifications are on for this device.');
  });

  it.each(['denied', 'default'] as const)('does not subscribe when the prompt ends as "%s", and can be tried again', async (answer) => {
    const page = await openPage({ answer });
    await page.tapEnable();
    expect(page.subscribe).not.toHaveBeenCalled();
    expect(page.posted()).toEqual([]);
    expect(page.status.textContent).toContain('Notifications are not allowed');
    expect(page.button).toMatchObject({ hidden: false, disabled: false });
  });

  it.each<[string, BrowserOptions]>([
    ['the gateway refuses the subscription', { subscribeOk: false }],
    ['the browser cannot subscribe', { subscribe: async () => { throw new Error('push service not available'); } }],
  ])('says so and can be tried again when %s', async (_name, opts) => {
    const page = await openPage(opts);
    await page.tapEnable();
    expect(page.status.textContent).toContain('Could not enable notifications');
    expect(page.button).toMatchObject({ hidden: false, disabled: false });
  });

  it('sends an existing subscription again and stays hidden', async () => {
    const page = await openPage({ existing: subscription, permission: 'granted' });
    expect(page.box.hidden).toBe(true);
    expect(page.posted().map((init) => JSON.parse(init?.body ?? ''))).toEqual([SUBSCRIPTION]);
  });

  it('offers the button again when the permission was withdrawn after subscribing', async () => {
    const page = await openPage({ existing: subscription, permission: 'default' });
    expect(page.box.hidden).toBe(false);
    expect(page.posted()).toEqual([]);
  });
});
