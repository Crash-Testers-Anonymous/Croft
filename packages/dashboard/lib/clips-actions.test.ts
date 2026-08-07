/**
 * Coverage for clips-actions.ts — thin requireRole/requireExactRoles-gated passthroughs to the
 * overlays service's clips endpoints.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, requireExactRolesMock, overlaysApiMock, revalidatePathMock } = vi.hoisted(
  () => ({
    requireRoleMock: vi.fn(),
    requireExactRolesMock: vi.fn(),
    overlaysApiMock: { postForm: vi.fn(), del: vi.fn() },
    revalidatePathMock: vi.fn(),
  }),
);
vi.mock('@/lib/authz', () => ({
  requireRole: requireRoleMock,
  requireExactRoles: requireExactRolesMock,
}));
vi.mock('@/lib/overlays', () => ({ overlaysApi: overlaysApiMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  overlaysApiMock.postForm.mockReset().mockResolvedValue(undefined);
  overlaysApiMock.del.mockReset().mockResolvedValue(undefined);
  revalidatePathMock.mockReset();
});

describe('clips-actions', () => {
  it('uploadClip requires editor role and posts the form to the clips upload endpoint', async () => {
    const { uploadClip } = await import('./clips-actions');
    const fd = new FormData();
    fd.set('file', new Blob(['data']), 'clip.mp4');

    await uploadClip(fd);

    expect(requireRoleMock).toHaveBeenCalledWith('editor');
    expect(overlaysApiMock.postForm).toHaveBeenCalledWith('/overlays/clips/uploads', fd);
    expect(revalidatePathMock).toHaveBeenCalledWith('/clips');
  });

  it('deleteClip requires owner/editor/mod and deletes by id', async () => {
    const { deleteClip } = await import('./clips-actions');

    await deleteClip(42);

    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    expect(overlaysApiMock.del).toHaveBeenCalledWith('/overlays/clips/uploads/42');
    expect(revalidatePathMock).toHaveBeenCalledWith('/clips');
  });

  it('does not call overlaysApi when the role check throws', async () => {
    requireRoleMock.mockRejectedValue(new Error('forbidden'));
    const { uploadClip } = await import('./clips-actions');
    const fd = new FormData();

    await expect(uploadClip(fd)).rejects.toThrow('forbidden');
    expect(overlaysApiMock.postForm).not.toHaveBeenCalled();
  });
});
