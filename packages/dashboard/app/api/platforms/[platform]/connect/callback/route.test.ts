/**
 * Regression: the callback only updated an existing platform_accounts row. Nothing creates the
 * Twitch bot row beforehand (Twitch has one app form, saved on the streamer row), so authorizing
 * the bot changed no rows and returned to /platforms with no error.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const jar = {
  get: (name: string) => (store.has(name) ? { name, value: store.get(name) as string } : undefined),
  delete: (name: string) => store.delete(name),
};

const { dbMock, completeConnectCallback } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  completeConnectCallback: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('@/lib/authz', () => ({ requireRole: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/origin', () => ({ resolveOrigin: () => 'https://streaming.example' }));
vi.mock('@/lib/platforms/connect', () => ({ completeConnectCallback }));
vi.mock('@streamtool/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@streamtool/shared')>()),
  encryptSecret: (v: string) => `enc(${v})`,
}));

type Row = Record<string, unknown>;

/** `updatedRows` is what the UPDATE matched: empty when the account has no row yet. */
function fakeDb(updatedRows: Row[]) {
  const inserted: Row[] = [];
  const updated: Row[] = [];
  return {
    inserted,
    updated,
    update: () => ({
      set: (values: Row) => {
        updated.push(values);
        return { where: () => ({ returning: () => Promise.resolve(updatedRows) }) };
      },
    }),
    insert: () => ({
      values: (values: Row) => {
        inserted.push(values);
        return Promise.resolve();
      },
    }),
  };
}

async function authorizeBot() {
  store.set('platform_connect_state', 'st-1');
  store.set('platform_connect_role', 'bot');
  const { GET } = await import('./route');
  return GET(
    new Request(
      'https://streaming.example/api/platforms/twitch/connect/callback?code=c&state=st-1',
    ),
    { params: Promise.resolve({ platform: 'twitch' }) },
  );
}

describe('GET /api/platforms/twitch/connect/callback', () => {
  beforeEach(() => {
    store.clear();
    completeConnectCallback.mockReset().mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      externalUserId: '42',
      username: 'my_bot',
      grantedScopes: ['user:write:chat'],
    });
  });

  it('creates the bot account the first time it is authorized', async () => {
    const fake = fakeDb([]);
    dbMock.mockReturnValue(fake);

    const res = await authorizeBot();

    expect(res.headers.get('location')).toBe('https://streaming.example/platforms');
    expect(fake.inserted).toEqual([
      expect.objectContaining({
        platform: 'twitch',
        role: 'bot',
        accessToken: 'enc(at)',
        refreshToken: 'enc(rt)',
        externalUserId: '42',
        username: 'my_bot',
        connectedAt: expect.any(Date),
      }),
    ]);
  });

  it('updates the existing row on a reconnect instead of adding a second one', async () => {
    const fake = fakeDb([{ id: 3 }]);
    dbMock.mockReturnValue(fake);

    await authorizeBot();

    expect(fake.updated).toHaveLength(1);
    expect(fake.inserted).toHaveLength(0);
  });
});
