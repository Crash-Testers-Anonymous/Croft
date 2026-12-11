/**
 * Regression coverage for the local-auth bootstrap invariant (S2): the
 * first-run "create the initial owner" flow must only ever succeed once,
 * and must always create that first account as 'owner'. See createFirstOwner
 * in local.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

describe('createFirstOwner', () => {
  beforeEach(() => {
    dbMock.mockReset();
  });

  it('creates the account when none exists yet, as owner', async () => {
    const { createFirstOwner } = await import('./local');
    dbMock.mockReturnValue(
      fakeDb([
        [], // existing-user check -> none
        [{ id: 1, username: 'zoe', role: 'owner' }], // insert
      ]),
    );

    const user = await createFirstOwner('zoe', 'hunter2hunter2');
    expect(user).toMatchObject({ id: 1, username: 'zoe', role: 'owner' });
  });

  it('refuses once any account already exists — bootstrap only works once', async () => {
    const { createFirstOwner } = await import('./local');
    dbMock.mockReturnValue(
      fakeDb([
        [{ id: 1 }], // existing-user check -> an account already exists
      ]),
    );

    await expect(createFirstOwner('someone-else', 'hunter2hunter2')).rejects.toThrow(
      'An account already exists',
    );
  });
});

describe('LOCAL_LOGIN_ENABLED=false (OIDC-only installs)', () => {
  beforeEach(() => {
    dbMock.mockReset();
    vi.stubEnv('LOCAL_LOGIN_ENABLED', 'false');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports local login as disabled', async () => {
    const { localLoginEnabled } = await import('./local');
    expect(localLoginEnabled()).toBe(false);
  });

  it('refuses the first-owner bootstrap, so only an SSO login can claim the install', async () => {
    const { createFirstOwner } = await import('./local');
    await expect(createFirstOwner('someone', 'hunter2hunter2')).rejects.toThrow(
      'Local login is disabled',
    );
    expect(dbMock).not.toHaveBeenCalled();
  });

  it('refuses password logins without touching the database', async () => {
    const { verifyLocalLogin } = await import('./local');
    await expect(verifyLocalLogin('zoe', 'hunter2hunter2')).resolves.toBeNull();
    expect(dbMock).not.toHaveBeenCalled();
  });

  it('refuses creating further local accounts', async () => {
    const { createLocalUser } = await import('./local');
    await expect(createLocalUser('someone', 'hunter2hunter2', 'mod')).rejects.toThrow(
      'Local login is disabled',
    );
  });
});

describe('localLoginEnabled default', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is on when LOCAL_LOGIN_ENABLED is unset, so existing installs keep working', async () => {
    vi.stubEnv('LOCAL_LOGIN_ENABLED', undefined);
    const { localLoginEnabled } = await import('./local');
    expect(localLoginEnabled()).toBe(true);
  });
});
