/**
 * Regression: the callback only updated an existing platform_accounts row. Nothing creates the
 * Twitch bot row beforehand (Twitch has one app form, saved on the streamer row), so authorizing
 * the bot changed no rows and returned to /platforms with no error.
 */
import { schema } from '@streamtool/db';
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

function fakeDb() {
  const upserts: { values: Row; target: unknown; set: Row }[] = [];
  return {
    upserts,
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoUpdate: async (c: { target: unknown; set: Row }) => {
          upserts.push({ values, ...c });
        },
      }),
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

  it('saves the bot account whether or not it has a row yet', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);

    const res = await authorizeBot();

    expect(res.headers.get('location')).toBe('https://streaming.example/platforms');
    const saved = {
      accessToken: 'enc(at)',
      refreshToken: 'enc(rt)',
      externalUserId: '42',
      username: 'my_bot',
      connectedAt: expect.any(Date),
    };
    expect(fake.upserts).toEqual([
      {
        values: expect.objectContaining({ platform: 'twitch', role: 'bot', ...saved }),
        target: [schema.platformAccounts.platform, schema.platformAccounts.role],
        set: expect.objectContaining(saved),
      },
    ]);
  });
});
