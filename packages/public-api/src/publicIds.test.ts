import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.PUBLIC_API_SESSION_SECRET = 'x'.repeat(32);
});
const mail = 'donor.person+tips@mail.example.org';
const donor = { platform: 'paypal', userId: mail, username: 'Ann Example', balance: 900 };
const rows = [
  donor,
  { ...donor, userId: `paypal:${mail}`, username: mail },
  { platform: 'twitch', userId: '12345678', username: 'vee', balance: 5 },
];
const core = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock('./coreClient.js', async (original) => ({ ...(await original<object>()), coreApi: core }));
const { createHttpApp } = await import('./http.js');
const { signSession } = await import('./identity.js');
const { publicId } = await import('./publicIds.js');

let server: Server;
let base: string;
beforeAll(async () => {
  server = createHttpApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  const leaky = [{ id: 1, name: `ask ${mail}`, description: mail, userId: mail }];
  Object.assign(core, {
    getLeaderboard: vi.fn().mockResolvedValue(rows),
    getSongQueue: vi
      .fn()
      .mockResolvedValue(
        rows.map((r, id) => ({ ...r, id, query: 'a song', status: 'queued', createdAt: 'now' })),
      ),
    getStore: vi.fn().mockResolvedValue(leaky),
    getCommands: vi.fn().mockResolvedValue(leaky),
    getEffects: vi.fn().mockResolvedValue({ effects: leaky }),
    getHistory: vi.fn().mockResolvedValue(leaky),
    getBalance: vi.fn().mockResolvedValue({ balance: 1, note: mail }),
    redeem: vi.fn().mockResolvedValue({ ok: false, error: mail }),
    submitSongRequest: vi.fn().mockResolvedValue({ ok: false, error: mail }),
    askEffect: vi.fn().mockResolvedValue({ ok: false, error: mail }),
  });
});

const viewer = { platform: 'twitch', userId: '1', username: 'v', displayName: mail } as const;
const headers = {
  cookie: `streamtool_viewer=${signSession(viewer)}`,
  'content-type': 'application/json',
};
const get = async (path: string) => (await fetch(base + path, { headers })).text();
const post = async (path: string, body: object) =>
  (await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) })).text();

describe('the public API', () => {
  it('names people on the leaderboard without their account id', async () => {
    expect(JSON.parse(await get('/leaderboard'))).toEqual([
      { platform: 'paypal', id: publicId('paypal', mail), username: 'Ann', balance: 900 },
      {
        platform: 'paypal',
        id: publicId('paypal', `paypal:${mail}`),
        username: 'Anonymous',
        balance: 900,
      },
      { platform: 'twitch', id: publicId('twitch', '12345678'), username: 'vee', balance: 5 },
    ]);
  });
  it('and in the song queue', async () => {
    const text = await get('/songqueue');
    expect(text).not.toMatch(/userId|12345678|Example/);
    expect(JSON.parse(text)[0]).toMatchObject({
      query: 'a song',
      requestedBy: { username: 'Ann' },
    });
  });
  it('gives the same viewer the same id, which is not a plain hash', async () => {
    const [{ id }] = JSON.parse(await get('/leaderboard'));
    expect(id).toBe(JSON.parse(await get('/songqueue'))[0].requestedBy.id);
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(mail).digest('hex')).not.toContain(id);
  });
  it('never answers with an e-mail, on any route', async () => {
    const paths = ['/leaderboard', '/songqueue', '/store', '/commands', '/effects'];
    paths.push('/effects/menu', '/me', '/me/points', '/me/history', '/health', '/nothing-here');
    const answers = await Promise.all(paths.map(get));
    answers.push(await post('/store/1/redeem', {}), await post('/songqueue', { query: 'x' }));
    answers.push(await post('/effects/1/request', { requestKey: 'abcdefgh' }));
    for (const text of answers) expect(text).not.toContain('mail.example.org');
    expect(answers.filter((a) => a.includes('[hidden]')).length).toBeGreaterThan(6);
  });
});
