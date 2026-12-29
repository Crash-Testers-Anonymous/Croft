import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.PUBLIC_API_SESSION_SECRET = 'x'.repeat(32);
});
const core = vi.hoisted(() => ({
  getEffects: vi.fn(),
  getTheme: vi.fn(async () => ({ primary: '#123456' })),
  askEffect: vi.fn(),
  readInvite: vi.fn(),
  acceptInvite: vi.fn(),
  readGuestPage: vi.fn(),
  stopGuest: vi.fn(),
}));
vi.mock('./coreClient.js', async (original) => ({ ...(await original<object>()), coreApi: core }));
const { createHttpApp } = await import('./http.js');
const { CoreApiError } = await import('./coreClient.js');
const { signSession } = await import('./identity.js');

let server: Server;
let base: string;
beforeAll(async () => {
  server = createHttpApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => vi.clearAllMocks());

const invite = 'A'.repeat(43);
const viewer = {
  platform: 'twitch',
  userId: '1',
  username: 'vee',
  displayName: 'Vee',
} as const;
const order = (body: object, cookie?: string) =>
  fetch(`${base}/effects/5/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

describe('asking for an effect', () => {
  const cookie = `streamtool_viewer=${signSession(viewer)}`;
  it('needs a sign-in', async () => {
    expect((await order({ requestKey: 'abcdefgh' })).status).toBe(401);
    expect(core.askEffect).not.toHaveBeenCalled();
  });
  it('takes who it is from the session, never from the body', async () => {
    core.askEffect.mockResolvedValue({ ok: true, message: 'on its way' });
    const body = { requestKey: 'abcdefgh', choice: 'cat', userId: '2', platform: 'kick' };
    expect((await order(body, cookie)).status).toBe(200);
    expect(core.askEffect).toHaveBeenCalledWith({
      ...viewer,
      effectId: 5,
      choice: 'cat',
      requestKey: 'abcdefgh',
    });
  });
  it.each([{}, { requestKey: 'a b' }, { requestKey: 'abcdefgh', choice: ['x'] }])(
    'refuses %j',
    async (body) => {
      expect((await order(body, cookie)).status).toBe(400);
      expect(core.askEffect).not.toHaveBeenCalled();
    },
  );
});

describe('guest pages', () => {
  it('escapes names, forbids outside scripts and sends no referrer', async () => {
    core.readInvite.mockResolvedValue({
      host: '<script>alert(1)</script>',
      login: 'friend',
      regular: false,
      authorizeUrl: 'https://id.twitch.tv/x?a=1&b="',
    });
    const res = await fetch(`${base}/guest/${invite}`);
    const html = await res.text();
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('a=1&amp;b=&quot;');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('set-cookie')).toContain('HttpOnly');
  });
  it('shows a used invite as a page, not as an error', async () => {
    core.readInvite.mockRejectedValue(new CoreApiError(404, { error: 'This invite was used.' }));
    const res = await fetch(`${base}/guest/${invite}`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('This invite was used.');
  });
  it.each([
    ['no cookie', ''],
    ['another state', `other.${invite}`],
    ['a broken token', 'state1.short'],
  ])('refuses the way back from Twitch with %s', async (_name, value) => {
    const res = await fetch(`${base}/guest/callback?code=c&state=state1`, {
      headers: value ? { cookie: `streamtool_guest_invite=${value}` } : {},
    });
    expect(res.status).toBe(400);
    expect(core.acceptInvite).not.toHaveBeenCalled();
  });
  it('finishes the sign-in in the browser that started it', async () => {
    core.acceptInvite.mockResolvedValue({ manageToken: 'M'.repeat(43) });
    const res = await fetch(`${base}/guest/callback?code=c&state=state1`, {
      headers: { cookie: `streamtool_guest_invite=state1.${invite}` },
      redirect: 'manual',
    });
    expect(core.acceptInvite).toHaveBeenCalledWith(invite, 'c');
    expect(res.headers.get('location')).toBe(`/guest/manage/${'M'.repeat(43)}`);
  });
  it('does not accept when the guest said no', async () => {
    const res = await fetch(`${base}/guest/callback?error=access_denied&state=state1`, {
      headers: { cookie: `streamtool_guest_invite=state1.${invite}` },
    });
    expect(await res.text()).toContain('Nothing is shared');
    expect(core.acceptInvite).not.toHaveBeenCalled();
  });
});
