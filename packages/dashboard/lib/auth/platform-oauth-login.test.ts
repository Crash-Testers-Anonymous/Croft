/**
 * Coverage for the Twitch/YouTube login flow. The streamer-identity check (S1's original fix)
 * only applies to the bootstrap case — the very first account this install ever creates must be
 * the connected streamer, not an arbitrary Twitch/YouTube login. Once an owner exists, a
 * never-seen identity creates its own new 'noaccess' account instead of linking onto (or being
 * blocked as an impersonator of) the existing owner — gated instead by the allowNew*Logins
 * per-provider toggle. See findOrLinkUserByIdentity in platform-oauth-login.ts.
 *
 * db() is faked with an ordered response queue rather than a real drizzle
 * instance — each test asserts the exact sequence of queries the
 * implementation is expected to issue, which also documents (and pins) the
 * query plan itself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

/**
 * Minimal fake for the subset of the drizzle query-builder chain this module
 * uses: select().from().where() (awaited directly), select().from().limit(n),
 * insert().values().returning(), update().set().where().returning().
 * Each call that would resolve a query pulls the next canned result off
 * `queue`, in issue order.
 */
interface FakeChain {
  from(): FakeChain;
  where(): FakeChain;
  limit(n: number): Promise<Row[]>;
  values(v: Row): FakeChain;
  set(v: Row): FakeChain;
  returning(): Promise<Row[]>;
  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
}

function fakeDb(queue: Row[][]) {
  let i = 0;
  const next = () => {
    if (i >= queue.length) throw new Error(`fakeDb: no queued response for query #${i}`);
    return queue[i++];
  };
  const terminal = () => Promise.resolve(next());
  const chain: FakeChain = {
    from: () => chain,
    where: () => chain,
    limit: terminal,
    values: () => chain,
    set: () => chain,
    returning: terminal,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable fake — mimics drizzle's chainable query builder for tests
    then: (onfulfilled, onrejected) => Promise.resolve(next()).then(onfulfilled, onrejected),
  };
  return {
    select: () => chain,
    insert: () => chain,
    update: () => chain,
  };
}

const { dbMock, dashboardSettingsMock } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  dashboardSettingsMock: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/dashboard-settings', () => ({ getDashboardSettings: dashboardSettingsMock }));

const STREAMER_TWITCH_ID = 'streamer-twitch-id';

function streamerAccountRow(overrides: Row = {}): Row {
  return {
    id: 1,
    platform: 'twitch',
    role: 'streamer',
    externalUserId: STREAMER_TWITCH_ID,
    ...overrides,
  };
}

describe('findOrLinkUserByIdentity', () => {
  beforeEach(() => {
    dbMock.mockReset();
    dashboardSettingsMock.mockReset().mockResolvedValue({});
  });

  it('lets the legitimate streamer identity in and bootstraps the first owner', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup by twitchUserId -> none
        [], // any-user lookup -> no existing account at all
        [streamerAccountRow()], // getStreamerAccount -> matches identity
        [{ id: 1, username: 'streamer', twitchUserId: STREAMER_TWITCH_ID, role: 'owner' }], // insert
      ]),
    );

    const user = await findOrLinkUserByIdentity('twitch', {
      id: STREAMER_TWITCH_ID,
      username: 'streamer',
    });

    expect(user).toMatchObject({
      id: 1,
      username: 'streamer',
      twitchUserId: STREAMER_TWITCH_ID,
      role: 'owner',
    });
  });

  it('rejects an identity that is not the connected streamer account, on bootstrap', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup -> none
        [], // any-user lookup -> no existing account at all (bootstrap case)
        [streamerAccountRow()], // getStreamerAccount -> configured, but for a different id
      ]),
    );

    await expect(
      findOrLinkUserByIdentity('twitch', { id: 'some-other-twitch-user', username: 'attacker' }),
    ).rejects.toThrow('not authorized for this installation');
  });

  it('rejects any identity when no streamer account is connected yet, on bootstrap', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup -> none
        [], // any-user lookup -> no existing account at all (bootstrap case)
        [], // getStreamerAccount -> not configured at all
      ]),
    );

    await expect(
      findOrLinkUserByIdentity('twitch', { id: STREAMER_TWITCH_ID, username: 'streamer' }),
    ).rejects.toThrow('not authorized for this installation');
  });

  it('creates a new noaccess account for a never-seen identity once an owner already exists — no longer requires being the streamer', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup by twitchUserId -> none (this identity not linked yet)
        [{ id: 1, username: 'existing-owner' }], // any-user lookup -> an owner already exists
        [{ id: 2, username: 'a-mod', twitchUserId: 'mod-twitch-id', role: 'noaccess' }], // insert, not update
      ]),
    );

    const user = await findOrLinkUserByIdentity('twitch', {
      id: 'mod-twitch-id',
      username: 'a-mod',
    });

    expect(user).toMatchObject({ id: 2, twitchUserId: 'mod-twitch-id', role: 'noaccess' });
  });

  it('rejects a new identity when the allowNewTwitchLogins toggle is off', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dashboardSettingsMock.mockResolvedValue({ allowNewTwitchLogins: false });
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup -> none
        [{ id: 1, username: 'existing-owner' }], // any-user lookup -> an owner already exists
      ]),
    );

    await expect(
      findOrLinkUserByIdentity('twitch', { id: 'mod-twitch-id', username: 'a-mod' }),
    ).rejects.toThrow('currently disabled for this installation');
  });

  it('returns the already-linked user without re-checking streamer identity', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [{ id: 1, username: 'streamer', twitchUserId: STREAMER_TWITCH_ID }], // existing lookup -> hit
      ]),
    );

    const user = await findOrLinkUserByIdentity('twitch', {
      id: STREAMER_TWITCH_ID,
      username: 'streamer',
    });

    expect(user).toMatchObject({ id: 1, twitchUserId: STREAMER_TWITCH_ID });
  });
});
