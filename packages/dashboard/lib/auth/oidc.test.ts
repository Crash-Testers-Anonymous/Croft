/**
 * Coverage for the OIDC login path: a first-time OIDC identity bootstraps the sole
 * 'owner' account if none exists yet, otherwise creates a new 'noaccess' account rather than
 * linking onto (or being blocked by) any existing user. See findOrLinkOidcUser in
 * oidc.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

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
vi.mock('openid-client', () => ({}));

describe('findOrLinkOidcUser', () => {
  beforeEach(() => {
    dbMock.mockReset();
  });

  it('bootstraps the first owner when no account exists yet', async () => {
    const { findOrLinkOidcUser } = await import('./oidc');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing lookup by oidcSub -> none
        [], // any-user lookup -> no existing account at all
        [{ id: 1, username: 'zoe', oidcSub: 'sub-1', role: 'owner' }], // insert
      ]),
    );

    const user = await findOrLinkOidcUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 1, oidcSub: 'sub-1', role: 'owner' });
  });

  it('creates a new noaccess account for a never-seen identity when an owner already exists', async () => {
    const { findOrLinkOidcUser } = await import('./oidc');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing lookup by oidcSub -> none (not linked yet)
        [{ id: 1, username: 'existing-owner' }], // any-user lookup -> already exists
        [{ id: 2, username: 'zoe', oidcSub: 'sub-1', role: 'noaccess' }], // insert, not update
      ]),
    );

    const user = await findOrLinkOidcUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 2, oidcSub: 'sub-1', role: 'noaccess' });
  });

  it('returns the already-linked user directly on repeat logins', async () => {
    const { findOrLinkOidcUser } = await import('./oidc');
    dbMock.mockReturnValue(fakeDb([[{ id: 1, username: 'zoe', oidcSub: 'sub-1', role: 'owner' }]]));

    const user = await findOrLinkOidcUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 1, oidcSub: 'sub-1' });
  });
});
