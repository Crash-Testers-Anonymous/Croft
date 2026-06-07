/**
 * Regression coverage for the single-owner invariant (S2) on the Keycloak
 * login path: a first-time Keycloak identity must link onto the existing
 * dashboard owner (however that owner was created) rather than silently
 * minting a second owner account. See findOrLinkKeycloakUser in keycloak.ts.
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

describe('findOrLinkKeycloakUser', () => {
  beforeEach(() => {
    dbMock.mockReset();
  });

  it('bootstraps the first owner when no account exists yet', async () => {
    const { findOrLinkKeycloakUser } = await import('./keycloak');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing lookup by keycloakSub -> none
        [], // owner lookup -> no existing owner
        [{ id: 1, username: 'zoe', keycloakSub: 'sub-1' }], // insert
      ]),
    );

    const user = await findOrLinkKeycloakUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 1, keycloakSub: 'sub-1' });
  });

  it('links a first-time Keycloak login onto the existing owner instead of creating a second account', async () => {
    const { findOrLinkKeycloakUser } = await import('./keycloak');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing lookup by keycloakSub -> none (not linked yet)
        [{ id: 1, username: 'existing-owner' }], // owner lookup -> already exists (e.g. local bootstrap)
        [{ id: 1, username: 'existing-owner', keycloakSub: 'sub-1' }], // update, not insert
      ]),
    );

    const user = await findOrLinkKeycloakUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 1, keycloakSub: 'sub-1' });
  });

  it('returns the already-linked user directly on repeat logins', async () => {
    const { findOrLinkKeycloakUser } = await import('./keycloak');
    dbMock.mockReturnValue(fakeDb([[{ id: 1, username: 'zoe', keycloakSub: 'sub-1' }]]));

    const user = await findOrLinkKeycloakUser({ sub: 'sub-1', username: 'zoe' });
    expect(user).toMatchObject({ id: 1, keycloakSub: 'sub-1' });
  });
});
