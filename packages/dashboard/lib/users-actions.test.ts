/**
 * Coverage for users-actions.ts — this is where the "exactly one owner" invariant is enforced in
 * application code (the DB only has a partial unique index blocking a SECOND owner; nothing at
 * the DB layer stops the only owner from being demoted or deleted). Getting createUser/
 * updateUserRole/deleteUser wrong here means either a lockout (no owner left) or a privilege-
 * escalation path (a non-owner minting a second owner).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireExactRolesMock, dbMock, createLocalUserMock, revalidatePathMock } = vi.hoisted(
  () => ({
    requireExactRolesMock: vi.fn(),
    dbMock: vi.fn(),
    createLocalUserMock: vi.fn(),
    revalidatePathMock: vi.fn(),
  }),
);
vi.mock('@/lib/authz', async () => {
  const actual = await vi.importActual<typeof import('./authz')>('./authz');
  return { ...actual, requireExactRoles: requireExactRolesMock };
});
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/auth/local', () => ({ createLocalUser: createLocalUserMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

type Row = Record<string, unknown>;

function fakeDb(selectRows: Row[] = []) {
  const updateCalls: { table: unknown; values: Row }[] = [];
  const deleteCalls: { table: unknown }[] = [];
  const insertCalls: { table: unknown; values: Row }[] = [];
  const chain = {
    from: () => chain,
    where: () => Promise.resolve(selectRows),
  };
  return {
    select: () => chain,
    update: (table: unknown) => ({
      set: (values: Row) => {
        updateCalls.push({ table, values });
        return { where: () => Promise.resolve() };
      },
    }),
    delete: (table: unknown) => {
      deleteCalls.push({ table });
      return { where: () => Promise.resolve() };
    },
    insert: (table: unknown) => ({
      values: (values: Row) => {
        insertCalls.push({ table, values });
        return Promise.resolve();
      },
    }),
    updateCalls,
    deleteCalls,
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
  createLocalUserMock.mockReset();
  revalidatePathMock.mockReset();
});

describe('createUser', () => {
  it('requires owner', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createUser } = await import('./users-actions');
    await createUser(formData({ username: 'bob', password: 'longenough1', role: 'editor' }));
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner']);
  });

  it('rejects creating a second owner', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createUser } = await import('./users-actions');
    await expect(
      createUser(formData({ username: 'bob', password: 'longenough1', role: 'owner' })),
    ).rejects.toThrow(/Cannot create a second owner/);
    expect(createLocalUserMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid role string', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createUser } = await import('./users-actions');
    await expect(
      createUser(formData({ username: 'bob', password: 'longenough1', role: 'superadmin' })),
    ).rejects.toThrow('invalid role "superadmin"');
  });

  it('rejects a short password or blank username', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createUser } = await import('./users-actions');
    await expect(
      createUser(formData({ username: 'bob', password: 'short', role: 'viewer' })),
    ).rejects.toThrow('Username is required and password must be at least 8 characters.');
    await expect(
      createUser(formData({ username: '', password: 'longenough1', role: 'viewer' })),
    ).rejects.toThrow();
  });

  it('creates the local user and revalidates /users on success', async () => {
    dbMock.mockReturnValue(fakeDb());
    const { createUser } = await import('./users-actions');
    await createUser(formData({ username: 'bob', password: 'longenough1', role: 'editor' }));
    expect(createLocalUserMock).toHaveBeenCalledWith('bob', 'longenough1', 'editor');
    expect(revalidatePathMock).toHaveBeenCalledWith('/users');
  });
});

describe('updateUserRole', () => {
  it('requires owner and validates the target role', async () => {
    dbMock.mockReturnValue(fakeDb([{ id: 2, role: 'viewer' }]));
    const { updateUserRole } = await import('./users-actions');
    await expect(updateUserRole(2, 'bogus')).rejects.toThrow('invalid role "bogus"');
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner']);
  });

  it('throws when the target user does not exist', async () => {
    dbMock.mockReturnValue(fakeDb([]));
    const { updateUserRole } = await import('./users-actions');
    await expect(updateUserRole(999, 'editor')).rejects.toThrow('User not found.');
  });

  it('rejects promoting a non-owner directly to owner', async () => {
    dbMock.mockReturnValue(fakeDb([{ id: 2, role: 'editor' }]));
    const { updateUserRole } = await import('./users-actions');
    await expect(updateUserRole(2, 'owner')).rejects.toThrow(/Cannot promote to owner directly/);
  });

  it('rejects demoting the current owner away from owner', async () => {
    dbMock.mockReturnValue(fakeDb([{ id: 1, role: 'owner' }]));
    const { updateUserRole } = await import('./users-actions');
    await expect(updateUserRole(1, 'editor')).rejects.toThrow(/Cannot demote the only owner/);
  });

  it('allows a legitimate role change between non-owner roles', async () => {
    const fake = fakeDb([{ id: 2, role: 'viewer' }]);
    dbMock.mockReturnValue(fake);
    const { updateUserRole } = await import('./users-actions');
    await updateUserRole(2, 'editor');
    expect(fake.updateCalls[0].values).toEqual({ role: 'editor' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/users');
  });
});

describe('deleteUser', () => {
  it('rejects deleting your own account', async () => {
    requireExactRolesMock.mockResolvedValue({ userId: 1, role: 'owner' });
    dbMock.mockReturnValue(fakeDb());
    const { deleteUser } = await import('./users-actions');
    await expect(deleteUser(1)).rejects.toThrow('Cannot delete your own account.');
  });

  it('rejects deleting the owner account (even by a different caller id, defense in depth)', async () => {
    requireExactRolesMock.mockResolvedValue({ userId: 1, role: 'owner' });
    dbMock.mockReturnValue(fakeDb([{ id: 2, role: 'owner' }]));
    const { deleteUser } = await import('./users-actions');
    await expect(deleteUser(2)).rejects.toThrow('Cannot delete the owner account.');
  });

  it('deletes a non-owner target and revalidates /users', async () => {
    requireExactRolesMock.mockResolvedValue({ userId: 1, role: 'owner' });
    const fake = fakeDb([{ id: 2, role: 'editor' }]);
    dbMock.mockReturnValue(fake);
    const { deleteUser } = await import('./users-actions');
    await deleteUser(2);
    expect(fake.deleteCalls).toHaveLength(1);
    expect(revalidatePathMock).toHaveBeenCalledWith('/users');
  });
});

describe('saveLoginToggles', () => {
  it('requires owner and inserts a fresh settings row when none exists', async () => {
    const fake = fakeDb([]);
    dbMock.mockReturnValue(fake);
    const { saveLoginToggles } = await import('./users-actions');
    await saveLoginToggles(formData({ allowNewTwitchLogins: 'on' }));
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner']);
    expect(fake.insertCalls[0].values).toMatchObject({
      name: 'dashboard-settings',
      config: { allowNewTwitchLogins: true, allowNewYoutubeLogins: false },
    });
  });

  it('merges into an existing settings row rather than replacing it', async () => {
    const fake = fakeDb([{ id: 5, config: { unrelatedKey: 'keep-me' } }]);
    dbMock.mockReturnValue(fake);
    const { saveLoginToggles } = await import('./users-actions');
    await saveLoginToggles(formData({ allowNewYoutubeLogins: 'on' }));
    expect(fake.updateCalls[0].values.config).toEqual({
      unrelatedKey: 'keep-me',
      allowNewTwitchLogins: false,
      allowNewYoutubeLogins: true,
    });
  });
});
