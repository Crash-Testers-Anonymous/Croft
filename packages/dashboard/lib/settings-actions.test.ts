/**
 * Coverage for settings-actions.ts's saveGeneralSettings — the "empty/invalid falls back to
 * core's own default, never persist garbage" convention repeated across ~6 numeric fields, plus
 * the per-platform watch-time rate map (0 allowed, unlike the others) and the secret-rotation/
 * simple-field actions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireExactRolesMock, dbMock, revalidatePathMock, encryptSecretMock } = vi.hoisted(() => ({
  requireExactRolesMock: vi.fn(),
  dbMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  encryptSecretMock: vi.fn((v: string) => `enc(${v})`),
}));
vi.mock('@/lib/authz', () => ({ requireExactRoles: requireExactRolesMock }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, encryptSecret: encryptSecretMock };
});

type Row = Record<string, unknown>;

function fakeDb(existingRow: Row | undefined = undefined) {
  const updateCalls: { values: Row }[] = [];
  const insertCalls: { values: Row }[] = [];
  const chain = {
    from: () => chain,
    where: () => Promise.resolve(existingRow ? [existingRow] : []),
  };
  return {
    select: () => chain,
    update: () => ({
      set: (values: Row) => {
        updateCalls.push({ values });
        return { where: () => Promise.resolve() };
      },
    }),
    insert: () => ({
      values: (values: Row) => {
        insertCalls.push({ values });
        return Promise.resolve();
      },
    }),
    updateCalls,
    insertCalls,
  };
}

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'owner' });
  dbMock.mockReset();
  revalidatePathMock.mockReset();
  encryptSecretMock.mockClear();
});

describe('saveGeneralSettings', () => {
  it('requires owner', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(new FormData());
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner']);
  });

  it('omits invalid/blank numeric fields instead of persisting garbage', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(
      formData({ retentionDays: '0', votekickThreshold: 'abc', currencyLabel: '' }),
    );
    const config = fake.insertCalls[0].values.config as Row;
    expect(config.retentionDays).toBeUndefined();
    expect(config.votekickThreshold).toBeUndefined();
    expect(config.currencyLabel).toBeUndefined();
  });

  it('persists valid numeric/text fields, converting votekickWindowSeconds to ms', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(
      formData({
        retentionDays: '30',
        currencyLabel: 'gems',
        votekickThreshold: '5',
        votekickWindowSeconds: '60',
        votekickTimeoutSeconds: '600',
        automodWarningsAllowed: '3',
      }),
    );
    const config = fake.insertCalls[0].values.config as Row;
    expect(config).toMatchObject({
      retentionDays: 30,
      currencyLabel: 'gems',
      votekickThreshold: 5,
      votekickWindowMs: 60_000,
      votekickTimeoutSeconds: 600,
      automodWarningsAllowed: 3,
    });
  });

  it('watch-time rates allow 0 (unlike the other numeric fields) and skip blank/invalid platforms', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(
      formData({
        watchTimeRate_twitch: '0',
        watchTimeRate_youtube: '-1',
        watchTimeRate_tiktok: '',
      }),
    );
    const config = fake.insertCalls[0].values.config as Row;
    expect(config.watchTimeRatesPerPlatform).toEqual({ twitch: 0 });
  });

  it('boolean checkboxes coerce from the "on" convention', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(formData({ chatLoggingEnabled: 'on' }));
    const config = fake.insertCalls[0].values.config as Row;
    expect(config.chatLoggingEnabled).toBe(true);
    expect(config.eventLoggingEnabled).toBe(false);
  });

  it('merges into an existing settings row rather than replacing it', async () => {
    const fake = fakeDb({ id: 5, config: { unrelatedKey: 'keep-me' } });
    dbMock.mockReturnValue(fake);
    const { saveGeneralSettings } = await import('./settings-actions');
    await saveGeneralSettings(formData({ currencyLabel: 'points' }));
    expect(fake.updateCalls[0].values.config).toMatchObject({
      unrelatedKey: 'keep-me',
      currencyLabel: 'points',
    });
  });
});

describe('rotatePublicApiToken', () => {
  it('generates and encrypts a fresh token, returns the plaintext once', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { rotatePublicApiToken } = await import('./settings-actions');
    const token = await rotatePublicApiToken();
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner']);
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
    expect(fake.insertCalls[0].values.config).toEqual({
      publicApiServiceToken: `enc(${token})`,
    });
  });
});

describe('saveYoutubeShortsSetting', () => {
  it('stores null when the broadcast id is blank', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveYoutubeShortsSetting } = await import('./settings-actions');
    await saveYoutubeShortsSetting(formData({ youtubeShortsBroadcastId: '  ' }));
    expect(fake.insertCalls[0].values.config).toEqual({ youtubeShortsBroadcastId: null });
  });
});

describe('saveRafflePollAliases', () => {
  it('parses comma/whitespace-separated aliases, lowercased, deduping blanks', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { saveRafflePollAliases } = await import('./settings-actions');
    await saveRafflePollAliases(
      formData({ raffleEnterAliases: 'Enter, JOIN  raffle', pollVoteAliases: '' }),
    );
    const config = fake.insertCalls[0].values.config as Row;
    expect(config.raffleEnterAliases).toEqual(['enter', 'join', 'raffle']);
    // Empty aliases fall back to the default ['vote'].
    expect(config.pollVoteAliases).toEqual(['vote']);
  });
});
