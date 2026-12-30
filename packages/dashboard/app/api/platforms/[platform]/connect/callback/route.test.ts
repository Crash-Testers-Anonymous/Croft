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

const { dbMock, completeConnectCallback, requireRole } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  requireRole: vi.fn(),
  completeConnectCallback: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('@/lib/authz', () => ({ requireRole }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/origin', () => ({ resolveOrigin: () => 'https://streaming.example' }));
vi.mock('@/lib/platforms/connect', () => ({ completeConnectCallback }));
vi.mock('@streamtool/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@streamtool/shared')>()),
  encryptSecret: (v: string) => `enc(${v})`,
}));

type Row = Record<string, unknown>;

function fakeDb(connected: Row[] = []) {
  const upserts: { values: Row; target: unknown; set: Row }[] = [];
  return {
    upserts,
    select: () => ({ from: () => ({ where: async () => connected }) }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoUpdate: async (c: { target: unknown; set: Row }) => {
          upserts.push({ values, ...c });
        },
      }),
    }),
  };
}

async function authorize(role: 'bot' | 'streamer') {
  store.set('platform_connect_state', 'st-1');
  store.set('platform_connect_role', role);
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
    requireRole.mockReset().mockResolvedValue({ userId: 2, role: 'editor' });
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

    const res = await authorize('bot');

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

  // Whoever logs in with the connected Twitch account opens the owner account.
  describe('the broadcaster account', () => {
    async function connect(role: string, connected: Row[]) {
      requireRole.mockResolvedValue({ userId: 2, role });
      const fake = fakeDb(connected);
      dbMock.mockReturnValue(fake);
      const res = await authorize('streamer');
      return { saved: fake.upserts.length, location: String(res.headers.get('location')) };
    }

    it('cannot be switched to another Twitch account by an editor', async () => {
      const { saved, location } = await connect('editor', [{ externalUserId: '1' }]);
      expect(saved).toBe(0);
      expect(location).toContain('Only%20the%20owner');
    });

    it('cannot be connected for the first time by an editor', async () => {
      expect((await connect('editor', [])).saved).toBe(0);
    });

    it('can be reconnected by an editor', async () => {
      expect((await connect('editor', [{ externalUserId: '42' }])).saved).toBe(1);
    });

    it('can be switched by the owner', async () => {
      expect((await connect('owner', [{ externalUserId: '1' }])).saved).toBe(1);
    });
  });
});
