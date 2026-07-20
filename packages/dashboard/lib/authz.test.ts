/**
 * Coverage for the per-action authz gate: requireRole/requireExactRoles. This is the file every
 * dashboard server action calls first — get it wrong and either everything 403s, or (worse)
 * nothing does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

interface FakeChain {
  from(): FakeChain;
  where(): Promise<Row[]>;
}

function fakeDb(rows: Row[]) {
  const chain: FakeChain = {
    from: () => chain,
    where: () => Promise.resolve(rows),
  };
  return { select: () => chain };
}

const { dbMock, sessionMock } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  sessionMock: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/session', () => ({ getSession: sessionMock }));

describe('requireRole', () => {
  beforeEach(() => {
    dbMock.mockReset();
    sessionMock.mockReset();
  });

  it('resolves when the caller meets the minimum role', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 1 });
    dbMock.mockReturnValue(fakeDb([{ id: 1, role: 'editor' }]));

    await expect(requireRole('viewer')).resolves.toEqual({ userId: 1, role: 'editor' });
  });

  it('resolves when the caller exceeds the minimum role', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 1 });
    dbMock.mockReturnValue(fakeDb([{ id: 1, role: 'owner' }]));

    await expect(requireRole('editor')).resolves.toEqual({ userId: 1, role: 'owner' });
  });

  it('rejects when the caller is below the minimum role', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 1 });
    dbMock.mockReturnValue(fakeDb([{ id: 1, role: 'viewer' }]));

    await expect(requireRole('editor')).rejects.toThrow('You do not have permission to do this.');
  });

  it('rejects a noaccess user even against the lowest real gate', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 1 });
    dbMock.mockReturnValue(fakeDb([{ id: 1, role: 'noaccess' }]));

    await expect(requireRole('viewer')).rejects.toThrow();
  });

  it('rejects when there is no session at all', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: undefined });

    await expect(requireRole('viewer')).rejects.toThrow('Not signed in.');
    expect(dbMock).not.toHaveBeenCalled();
  });

  it('rejects when the session references a user that no longer exists', async () => {
    const { requireRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 999 });
    dbMock.mockReturnValue(fakeDb([]));

    await expect(requireRole('viewer')).rejects.toThrow('Account no longer exists.');
  });
});

describe('requireExactRoles', () => {
  beforeEach(() => {
    dbMock.mockReset();
    sessionMock.mockReset();
  });

  it('resolves when the caller is in the allow-list', async () => {
    const { requireExactRoles } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 2 });
    dbMock.mockReturnValue(fakeDb([{ id: 2, role: 'mod' }]));

    await expect(requireExactRoles(['mod', 'owner'])).resolves.toEqual({
      userId: 2,
      role: 'mod',
    });
  });

  it('rejects a higher-ranked role that is not in the explicit allow-list', async () => {
    // The whole reason requireExactRoles exists: 'mod' isn't a numeric subset of 'editor', so an
    // editor calling a mod-only action must NOT be let through just because editor outranks mod
    // on the ROLE_RANK scale.
    const { requireExactRoles } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 3 });
    dbMock.mockReturnValue(fakeDb([{ id: 3, role: 'editor' }]));

    await expect(requireExactRoles(['mod', 'owner'])).rejects.toThrow();
  });

  it('rejects when the caller role is not in the allow-list at all', async () => {
    const { requireExactRoles } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 4 });
    dbMock.mockReturnValue(fakeDb([{ id: 4, role: 'viewer' }]));

    await expect(requireExactRoles(['owner'])).rejects.toThrow();
  });
});

describe('getCurrentUserRole', () => {
  beforeEach(() => {
    dbMock.mockReset();
    sessionMock.mockReset();
  });

  it('returns the userId and role when signed in', async () => {
    const { getCurrentUserRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 5 });
    dbMock.mockReturnValue(fakeDb([{ id: 5, role: 'mod' }]));

    await expect(getCurrentUserRole()).resolves.toEqual({ userId: 5, role: 'mod' });
  });

  it('returns null instead of throwing when there is no session', async () => {
    const { getCurrentUserRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: undefined });

    await expect(getCurrentUserRole()).resolves.toBeNull();
  });

  it('returns null instead of throwing when the account no longer exists', async () => {
    const { getCurrentUserRole } = await import('./authz');
    sessionMock.mockResolvedValue({ userId: 999 });
    dbMock.mockReturnValue(fakeDb([]));

    await expect(getCurrentUserRole()).resolves.toBeNull();
  });
});
