/**
 * Coverage for overlays-actions.ts and tts-actions.ts — thin requireRole-gated passthroughs to
 * the overlays/tts services' own HTTP clients (overlaysApi/ttsApi). The value here is pinning
 * exact endpoint paths/bodies and the overlay-name validation regex (NAME_RE) that guards two
 * separate write paths (createOverlayFromHtml, uploadOverlayFiles) against path-traversal-ish
 * names.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, overlaysApiMock, ttsApiMock, revalidatePathMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  overlaysApiMock: { post: vi.fn(), del: vi.fn(), postForm: vi.fn(), get: vi.fn() },
  ttsApiMock: { post: vi.fn(), del: vi.fn(), get: vi.fn() },
  revalidatePathMock: vi.fn(),
}));
vi.mock('@/lib/authz', () => ({ requireRole: requireRoleMock }));
vi.mock('@/lib/overlays', () => ({ overlaysApi: overlaysApiMock }));
vi.mock('@/lib/tts', () => ({ ttsApi: ttsApiMock }));
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  overlaysApiMock.post.mockReset().mockResolvedValue(undefined);
  overlaysApiMock.del.mockReset().mockResolvedValue(undefined);
  overlaysApiMock.postForm.mockReset().mockResolvedValue(undefined);
  ttsApiMock.post.mockReset().mockResolvedValue(undefined);
  ttsApiMock.del.mockReset().mockResolvedValue(undefined);
  revalidatePathMock.mockReset();
});

describe('overlays-actions', () => {
  it('testFireOverlay posts to /overlays/:name/test and returns the result', async () => {
    overlaysApiMock.post.mockResolvedValue({ ok: true, delivered: 3 });
    const { testFireOverlay } = await import('./overlays-actions');
    await expect(testFireOverlay('tip-cup')).resolves.toEqual({ ok: true, delivered: 3 });
    expect(overlaysApiMock.post).toHaveBeenCalledWith('/overlays/tip-cup/test', {});
  });

  it('saveTipCupConfig parses conversionRates JSON and numeric fields', async () => {
    const { saveTipCupConfig } = await import('./overlays-actions');
    await saveTipCupConfig(
      formData({
        resetPeriod: 'monthly',
        timezone: 'America/New_York',
        goalUnits: '500',
        unitLabel: '$',
        conversionRates: '{"bits":0.01}',
      }),
    );
    expect(overlaysApiMock.post).toHaveBeenCalledWith('/overlays/tip-cup/config', {
      resetPeriod: 'monthly',
      timezone: 'America/New_York',
      goalUnits: 500,
      unitLabel: '$',
      conversionRates: { bits: 0.01 },
    });
  });

  it('resetTipCup and saveCreditsConfig hit the right endpoints', async () => {
    const { resetTipCup, saveCreditsConfig } = await import('./overlays-actions');
    await resetTipCup();
    expect(overlaysApiMock.post).toHaveBeenCalledWith('/overlays/tip-cup/reset', {});
    await saveCreditsConfig(formData({ topPointsCount: '5' }));
    expect(overlaysApiMock.post).toHaveBeenCalledWith(
      '/overlays/credits/config',
      expect.objectContaining({ topPointsCount: 5 }),
    );
  });

  it('createOverlayFromHtml rejects names with invalid characters', async () => {
    const { createOverlayFromHtml } = await import('./overlays-actions');
    await expect(
      createOverlayFromHtml(formData({ name: '../evil', html: '<div></div>' })),
    ).rejects.toThrow('Overlay name may only contain letters, numbers, "_", and "-".');
    expect(overlaysApiMock.post).not.toHaveBeenCalled();
  });

  it('createOverlayFromHtml accepts a valid name and requires non-blank html', async () => {
    const { createOverlayFromHtml } = await import('./overlays-actions');
    await expect(
      createOverlayFromHtml(formData({ name: 'my_overlay-1', html: '  ' })),
    ).rejects.toThrow('HTML is required.');
    await createOverlayFromHtml(formData({ name: 'my_overlay-1', html: '<h1>hi</h1>' }));
    expect(overlaysApiMock.post).toHaveBeenCalledWith('/overlays/user/my_overlay-1', {
      html: '<h1>hi</h1>',
    });
  });

  it('uploadOverlayFiles rejects an invalid name and requires at least one non-empty file', async () => {
    const { uploadOverlayFiles } = await import('./overlays-actions');
    await expect(uploadOverlayFiles(formData({ name: 'bad name!' }))).rejects.toThrow(
      'Overlay name may only contain letters, numbers, "_", and "-".',
    );

    const fdNoFiles = new FormData();
    fdNoFiles.set('name', 'good-name');
    await expect(uploadOverlayFiles(fdNoFiles)).rejects.toThrow(
      'Choose at least one file, including an index.html.',
    );
  });

  it('uploadOverlayFiles re-keys files under "files" and filters out empty ones', async () => {
    const { uploadOverlayFiles } = await import('./overlays-actions');
    const fd = new FormData();
    fd.set('name', 'good-name');
    const realFile = new File(['<html></html>'], 'index.html', { type: 'text/html' });
    const emptyFile = new File([], 'empty.txt');
    fd.append('files', realFile);
    fd.append('files', emptyFile);

    await uploadOverlayFiles(fd);

    expect(overlaysApiMock.postForm).toHaveBeenCalledTimes(1);
    const [path, upload] = overlaysApiMock.postForm.mock.calls[0];
    expect(path).toBe('/overlays/user/good-name/upload');
    const uploadedFiles = (upload as FormData).getAll('files');
    expect(uploadedFiles).toHaveLength(1);
    expect((uploadedFiles[0] as File).name).toBe('index.html');
  });

  it('deleteUserOverlay deletes by name and revalidates /overlays', async () => {
    const { deleteUserOverlay } = await import('./overlays-actions');
    await deleteUserOverlay('my-overlay');
    expect(overlaysApiMock.del).toHaveBeenCalledWith('/overlays/user/my-overlay');
    expect(revalidatePathMock).toHaveBeenCalledWith('/overlays');
  });
});

describe('tts-actions', () => {
  it('skipQueue / removeQueueItem hit the right endpoints', async () => {
    const { skipQueue, removeQueueItem } = await import('./tts-actions');
    await skipQueue();
    expect(ttsApiMock.post).toHaveBeenCalledWith('/queue/skip', {});
    await removeQueueItem('abc-123');
    expect(ttsApiMock.del).toHaveBeenCalledWith('/queue/abc-123');
  });

  it('uploadSfx forwards the raw FormData to ttsApi.post', async () => {
    const { uploadSfx } = await import('./tts-actions');
    const fd = new FormData();
    fd.set('name', 'boop');
    await uploadSfx(fd);
    expect(ttsApiMock.post).toHaveBeenCalledWith('/sfx', fd);
  });

  it('deleteSfx / addVoiceProfile / deleteVoiceProfile', async () => {
    const { deleteSfx, addVoiceProfile, deleteVoiceProfile } = await import('./tts-actions');
    await deleteSfx(1);
    expect(ttsApiMock.del).toHaveBeenCalledWith('/sfx/1');

    await addVoiceProfile(
      formData({
        platform: 'twitch',
        userId: '1',
        username: 'bob',
        engine: 'piper',
        voiceId: 'v1',
      }),
    );
    expect(ttsApiMock.post).toHaveBeenCalledWith('/voices', {
      platform: 'twitch',
      userId: '1',
      username: 'bob',
      engine: 'piper',
      voiceId: 'v1',
    });

    await deleteVoiceProfile(2);
    expect(ttsApiMock.del).toHaveBeenCalledWith('/voices/2');
  });

  it('saveTtsSettings parses blockedWords CSV, trims and drops blanks', async () => {
    const { saveTtsSettings } = await import('./tts-actions');
    await saveTtsSettings(
      formData({
        defaultEngine: 'piper',
        chatTtsEnabled: 'on',
        minUserLevel: 'everyone',
        maxMessageLength: '150',
        blockedWords: ' bad1 , bad2,, bad3 ',
        dailyCloudCharacterBudget: '10000',
        perUserCloudCooldownMs: '5000',
      }),
    );
    expect(ttsApiMock.post).toHaveBeenCalledWith('/settings', {
      defaultEngine: 'piper',
      chatTts: {
        enabled: true,
        minUserLevel: 'everyone',
        maxMessageLength: 150,
        blockedWords: ['bad1', 'bad2', 'bad3'],
      },
      costControl: {
        dailyCloudCharacterBudget: 10000,
        perUserCloudCooldownMs: 5000,
      },
    });
  });

  it('saveEngineCredentials forwards every form field as a string entry', async () => {
    const { saveEngineCredentials } = await import('./tts-actions');
    await saveEngineCredentials('elevenlabs', formData({ apiKey: 'sk-123', region: 'us' }));
    expect(ttsApiMock.post).toHaveBeenCalledWith('/settings/credentials/elevenlabs', {
      apiKey: 'sk-123',
      region: 'us',
    });
  });
});
