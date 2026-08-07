/**
 * Coverage for the simple per-row enable/disable toggles in actions-shared.ts — each one gates on
 * a specific role, updates exactly one row by id, and revalidates the page(s) that show it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dbMock, requireRoleMock, requireExactRolesMock, revalidatePathMock } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  requireRoleMock: vi.fn(),
  requireExactRolesMock: vi.fn(),
  revalidatePathMock: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@/lib/authz', () => ({
  requireRole: requireRoleMock,
  requireExactRoles: requireExactRolesMock,
}));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

interface FakeChain {
  set(v: Record<string, unknown>): FakeChain;
  where(): Promise<void>;
}

function fakeDb() {
  const calls: { table: unknown; values?: Record<string, unknown> }[] = [];
  const update = (table: unknown) => {
    const chain: FakeChain = {
      set: (values) => {
        calls.push({ table, values });
        return chain;
      },
      where: () => Promise.resolve(),
    };
    return chain;
  };
  return { update, calls };
}

describe('actions-shared', () => {
  beforeEach(() => {
    dbMock.mockReset();
    requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
    requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'mod' });
    revalidatePathMock.mockReset();
  });

  it('toggleIntegration requires editor, updates enabled, revalidates /integrations and /', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { toggleIntegration } = await import('./actions-shared');

    await toggleIntegration(5, true);

    expect(requireRoleMock).toHaveBeenCalledWith('editor');
    expect(fake.calls[0].values).toEqual({ enabled: true });
    expect(revalidatePathMock).toHaveBeenCalledWith('/integrations');
    expect(revalidatePathMock).toHaveBeenCalledWith('/');
  });

  it('togglePersona requires editor, updates enabled, revalidates /personas and /', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { togglePersona } = await import('./actions-shared');

    await togglePersona(7, false);

    expect(requireRoleMock).toHaveBeenCalledWith('editor');
    expect(fake.calls[0].values).toEqual({ enabled: false });
    expect(revalidatePathMock).toHaveBeenCalledWith('/personas');
    expect(revalidatePathMock).toHaveBeenCalledWith('/');
  });

  it('toggleRewardItem requires owner/editor/mod, updates enabled, revalidates /rewards only', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { toggleRewardItem } = await import('./actions-shared');

    await toggleRewardItem(9, true);

    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    expect(fake.calls[0].values).toEqual({ enabled: true });
    expect(revalidatePathMock).toHaveBeenCalledWith('/rewards');
    expect(revalidatePathMock).not.toHaveBeenCalledWith('/');
  });

  it('toggleScheduledTrigger requires editor, updates enabled, revalidates /timers only', async () => {
    const fake = fakeDb();
    dbMock.mockReturnValue(fake);
    const { toggleScheduledTrigger } = await import('./actions-shared');

    await toggleScheduledTrigger(3, false);

    expect(requireRoleMock).toHaveBeenCalledWith('editor');
    expect(fake.calls[0].values).toEqual({ enabled: false });
    expect(revalidatePathMock).toHaveBeenCalledWith('/timers');
  });

  it('rejects and never touches the db when the caller lacks the required role', async () => {
    requireRoleMock.mockRejectedValue(new Error('You do not have permission to do this.'));
    const { toggleIntegration } = await import('./actions-shared');

    await expect(toggleIntegration(1, true)).rejects.toThrow(
      'You do not have permission to do this.',
    );
    expect(dbMock).not.toHaveBeenCalled();
  });
});
