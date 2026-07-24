import type { Database } from '@streamtool/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listClipUploadsMock = vi.fn();
const fetchTwitchTopClipsMock = vi.fn();

vi.mock('./clips.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./clips.js')>();
  return { ...actual, listClipUploads: listClipUploadsMock };
});
vi.mock('./twitch-client.js', () => ({ fetchTwitchTopClips: fetchTwitchTopClipsMock }));

const { getClipPool } = await import('./clips-snapshot.js');

const fakeDb = {} as Database;

describe('getClipPool', () => {
  beforeEach(() => {
    listClipUploadsMock.mockReset();
    fetchTwitchTopClipsMock.mockReset();
  });

  it('merges local uploads and Twitch clips when no orientation filter is given', async () => {
    listClipUploadsMock.mockResolvedValue([
      { id: 1, name: 'Upload A', filePath: 'a.mp4', orientation: 'horizontal' },
    ]);
    fetchTwitchTopClipsMock.mockResolvedValue([
      {
        id: 'tc1',
        url: 'https://clips.twitch.tv/tc1',
        embedUrl: 'https://clips.twitch.tv/embed?clip=tc1',
        title: 'Twitch Clip',
        creatorDisplayName: 'Someone',
        views: 10,
        createdAt: new Date().toISOString(),
        thumbnailUrl: 'https://example.com/thumb.jpg',
        durationSeconds: 30,
      },
    ]);

    const pool = await getClipPool(fakeDb, undefined);

    expect(pool).toHaveLength(2);
    expect(pool.find((c) => c.source === 'upload')?.fileUrl).toBe('/overlays/clips/files/a.mp4');
    expect(pool.find((c) => c.source === 'twitch')?.embedUrl).toBe(
      'https://clips.twitch.tv/embed?clip=tc1',
    );
    expect(listClipUploadsMock).toHaveBeenCalledWith(fakeDb, undefined);
    expect(fetchTwitchTopClipsMock).toHaveBeenCalled();
  });

  it('skips fetching Twitch clips entirely when filtering to vertical only', async () => {
    listClipUploadsMock.mockResolvedValue([
      { id: 2, name: 'Vertical clip', filePath: 'v.mp4', orientation: 'vertical' },
    ]);

    const pool = await getClipPool(fakeDb, 'vertical');

    expect(pool).toHaveLength(1);
    expect(pool[0].source).toBe('upload');
    expect(pool[0].orientation).toBe('vertical');
    expect(listClipUploadsMock).toHaveBeenCalledWith(fakeDb, 'vertical');
    expect(fetchTwitchTopClipsMock).not.toHaveBeenCalled();
  });

  it('still fetches Twitch clips when filtering to horizontal (Twitch clips are always landscape)', async () => {
    listClipUploadsMock.mockResolvedValue([]);
    fetchTwitchTopClipsMock.mockResolvedValue([]);

    await getClipPool(fakeDb, 'horizontal');

    expect(fetchTwitchTopClipsMock).toHaveBeenCalled();
  });

  it('returns an empty pool when both sources have nothing', async () => {
    listClipUploadsMock.mockResolvedValue([]);
    fetchTwitchTopClipsMock.mockResolvedValue([]);

    const pool = await getClipPool(fakeDb, undefined);

    expect(pool).toEqual([]);
  });
});
