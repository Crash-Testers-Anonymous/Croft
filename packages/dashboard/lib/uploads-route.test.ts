/** /api/uploads/[kind]: who may upload, and how much. */
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ requireRole: vi.fn(), asset: vi.fn(), other: vi.fn() }));
vi.mock('@/lib/authz', () => ({ requireRole: mocks.requireRole }));
vi.mock('@/lib/overlay-settings-actions', () => ({ uploadOverlayAsset: mocks.asset }));
vi.mock('@/lib/clips-actions', () => ({ uploadClip: mocks.other }));
vi.mock('@/lib/overlays-actions', () => ({ uploadOverlayFiles: mocks.other }));
vi.mock('@/lib/tts-actions', () => ({ uploadSfx: mocks.other }));

import { POST } from '../app/api/uploads/[kind]/route';
import { config } from '../proxy';

beforeEach(() => {
  mocks.requireRole.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  mocks.asset.mockReset().mockResolvedValue(undefined);
});

async function post(headers: Record<string, string> = {}, kind = 'asset') {
  const formData = vi.fn(async () => new FormData());
  const request = { headers: new Headers({ 'content-length': '1000', ...headers }), formData };
  const res = await POST(request as unknown as Request, { params: Promise.resolve({ kind }) });
  return { status: res.status, body: await res.json(), read: formData.mock.calls.length > 0 };
}

it('hands the form to the upload it names', async () => {
  expect(await post({ 'sec-fetch-site': 'same-origin' })).toMatchObject({ status: 200 });
  expect(mocks.asset).toHaveBeenCalledOnce();
  expect((await post({}, 'login')).status).toBe(404);
});

it('reads nothing from strangers, other sites, or what is too large', async () => {
  const tooLarge = String(53 * 1024 * 1024);
  expect(await post({ 'content-length': tooLarge })).toMatchObject({ status: 413, read: false });
  expect(await post({ 'sec-fetch-site': 'cross-site' })).toMatchObject({
    status: 403,
    read: false,
  });
  mocks.requireRole.mockRejectedValue(new Error('no'));
  expect(await post()).toMatchObject({ status: 403, read: false });
  expect(mocks.asset).not.toHaveBeenCalled();
});

it('says what the service said', async () => {
  mocks.asset.mockRejectedValue(new Error('{"error":"SVG files are not allowed"}'));
  expect(await post()).toMatchObject({ status: 400, body: { error: 'SVG files are not allowed' } });
});

it('is the only path that goes around the size limit of the proxy', () => {
  const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);
  expect(matches('/api/uploads/asset')).toBe(false);
  for (const path of ['/', '/login', '/api/auth/login', '/overlays', '/api/uploadsx']) {
    expect(matches(path)).toBe(true);
  }
});
