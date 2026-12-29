/**
 * Coverage for lib/platforms/actions.ts — OAuth-app credential storage and account
 * enable/disable/disconnect. saveOAuthApp/saveTikTokAccount encrypt secrets before persisting;
 * disconnectAccount must null out both tokens (not just one) so a disabled/removed account can't
 * keep acting via a stale refresh token.
 */
import { schema } from '@streamtool/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, dbMock, revalidatePathMock, encryptSecretMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  dbMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  encryptSecretMock: vi.fn((v: string) => `enc(${v})`),
}));
vi.mock('@/lib/authz', () => ({ requireRole: requireRoleMock }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, encryptSecret: encryptSecretMock };
});

type Row = Record<string, unknown>;

function fakeDb() {
  const updateCalls: { values: Row }[] = [];
  const insertCalls: { values: Row }[] = [];
  const conflicts: { target: unknown; set: Row }[] = [];
  return {
    update: () => ({
      set: (values: Row) => {
        updateCalls.push({ values });
        return { where: () => Promise.resolve() };
      },
    }),
    insert: () => ({
      values: (values: Row) => {
        insertCalls.push({ values });
        return {
          onConflictDoUpdate: async (c: { target: unknown; set: Row }) => {
            conflicts.push(c);
          },
        };
      },
    }),
    updateCalls,
    insertCalls,
    conflicts,
  };
}

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  dbMock.mockReset();
  revalidatePathMock.mockReset();
  encryptSecretMock.mockClear();
});

describe('saveOAuthApp', () => {
  it('requires clientId and clientSecret', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { saveOAuthApp } = await import('./actions');
    await expect(
      saveOAuthApp('twitch', 'streamer', formData({ clientId: '', clientSecret: 'x' })),
    ).rejects.toThrow('Client ID and secret are required');
  });

  it('encrypts both client id and secret before inserting a new row', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveOAuthApp } = await import('./actions');
    await saveOAuthApp(
      'twitch',
      'streamer',
      formData({ clientId: 'cid', clientSecret: 'csecret' }),
    );
    expect(fake.insertCalls[0].values).toEqual({
      platform: 'twitch',
      role: 'streamer',
      oauthClientId: 'enc(cid)',
      oauthClientSecret: 'enc(csecret)',
    });
  });

  it('updates the account that already has this platform and role', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveOAuthApp } = await import('./actions');
    await saveOAuthApp('youtube', 'bot', formData({ clientId: 'cid', clientSecret: 'csecret' }));
    expect(fake.conflicts).toEqual([
      {
        target: [schema.platformAccounts.platform, schema.platformAccounts.role],
        set: {
          oauthClientId: 'enc(cid)',
          oauthClientSecret: 'enc(csecret)',
          updatedAt: expect.any(Date),
        },
      },
    ]);
  });

  it('only sets botUsername when explicitly given', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveOAuthApp } = await import('./actions');
    await saveOAuthApp(
      'twitch',
      'bot',
      formData({ clientId: 'cid', clientSecret: 'csecret', botUsername: 'my_bot' }),
    );
    expect(fake.insertCalls[0].values.username).toBe('my_bot');
  });
});

describe('saveTikTokAccount', () => {
  it('requires a username', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { saveTikTokAccount } = await import('./actions');
    await expect(saveTikTokAccount(formData({ username: '' }))).rejects.toThrow(
      'Username is required',
    );
  });

  it('encrypts the session id as accessToken and stamps connectedAt', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveTikTokAccount } = await import('./actions');
    await saveTikTokAccount(formData({ username: 'streamer1', sessionId: 'sid123' }));
    expect(fake.insertCalls[0].values).toMatchObject({
      platform: 'tiktok',
      role: 'streamer',
      username: 'streamer1',
      accessToken: 'enc(sid123)',
    });
    expect(fake.insertCalls[0].values.connectedAt).toBeInstanceOf(Date);
  });

  it('stores null accessToken when sessionId is blank', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveTikTokAccount } = await import('./actions');
    await saveTikTokAccount(formData({ username: 'streamer1' }));
    expect(fake.insertCalls[0].values.accessToken).toBeNull();
  });
});

describe('disconnectAccount', () => {
  it('nulls out accessToken, refreshToken, and connectedAt', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { disconnectAccount } = await import('./actions');
    await disconnectAccount('twitch', 'streamer');
    expect(fake.updateCalls[0].values).toMatchObject({
      accessToken: null,
      refreshToken: null,
      connectedAt: null,
    });
  });
});

describe('setAccountEnabled', () => {
  it('updates the enabled flag by id without touching tokens', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { setAccountEnabled } = await import('./actions');
    await setAccountEnabled(4, false);
    expect(fake.updateCalls[0].values).toMatchObject({ enabled: false });
    expect(fake.updateCalls[0].values).not.toHaveProperty('accessToken');
  });
});
