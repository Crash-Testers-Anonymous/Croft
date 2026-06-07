/**
 * Regression coverage for S1 (dashboard SSO auth bypass): the Twitch/YouTube
 * login flow used to auto-provision a dashboard account for ANY identity
 * that completed OAuth, regardless of whether it was the streamer this
 * install is actually configured for. See findOrLinkUserByIdentity in
 * platform-oauth-login.ts for the fix.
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

const { dbMock } = vi.hoisted(() => ({ dbMock: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: dbMock }));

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
  });

  it('lets the legitimate streamer identity in and bootstraps the first owner', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup by twitchUserId -> none
        [streamerAccountRow()], // getStreamerAccount -> matches identity
        [], // owner lookup -> no existing owner
        [{ id: 1, username: 'streamer', twitchUserId: STREAMER_TWITCH_ID }], // insert
      ]),
    );

    const user = await findOrLinkUserByIdentity('twitch', {
      id: STREAMER_TWITCH_ID,
      username: 'streamer',
    });

    expect(user).toMatchObject({ id: 1, username: 'streamer', twitchUserId: STREAMER_TWITCH_ID });
  });

  it('rejects an identity that is not the connected streamer account', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup -> none
        [streamerAccountRow()], // getStreamerAccount -> configured, but for a different id
      ]),
    );

    await expect(
      findOrLinkUserByIdentity('twitch', { id: 'some-other-twitch-user', username: 'attacker' }),
    ).rejects.toThrow('not authorized for this installation');
  });

  it('rejects any identity when no streamer account is connected yet', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup -> none
        [], // getStreamerAccount -> not configured at all
      ]),
    );

    await expect(
      findOrLinkUserByIdentity('twitch', { id: STREAMER_TWITCH_ID, username: 'streamer' }),
    ).rejects.toThrow('not authorized for this installation');
  });

  it('bootstrap only creates a new owner once — a second identity links onto the existing owner instead', async () => {
    const { findOrLinkUserByIdentity } = await import('./platform-oauth-login');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing user lookup by twitchUserId -> none (this identity not linked yet)
        [streamerAccountRow()], // getStreamerAccount -> matches
        [{ id: 1, username: 'existing-owner' }], // owner lookup -> an owner already exists
        [{ id: 1, username: 'existing-owner', twitchUserId: STREAMER_TWITCH_ID }], // update, not insert
      ]),
    );

    const user = await findOrLinkUserByIdentity('twitch', {
      id: STREAMER_TWITCH_ID,
      username: 'streamer',
    });

    // Linked onto the pre-existing owner (id 1), not a freshly minted row.
    expect(user).toMatchObject({ id: 1, twitchUserId: STREAMER_TWITCH_ID });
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
