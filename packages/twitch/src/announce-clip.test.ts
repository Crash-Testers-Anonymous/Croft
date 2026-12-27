import { describe, expect, it, vi } from 'vitest';
import { announceClip } from './commands.js';

const noWait = async () => undefined;

describe('announceClip', () => {
  it('posts to Discord once the clip exists', async () => {
    const getClipById = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ url: 'https://clips.twitch.tv/abc' });
    const publish = vi.fn().mockResolvedValue(1);
    await announceClip(
      { clips: { getClipById } } as never,
      { publish } as never,
      'abc',
      { purpose: 'clips', message: 'boss' },
      { _runId: 7 },
      noWait,
    );
    expect(JSON.parse(publish.mock.calls[0][1])).toEqual({
      target: 'integrations',
      type: 'discord.send',
      payload: {
        purpose: 'clips',
        message: 'boss\nhttps://clips.twitch.tv/abc',
        _runId: 7,
        _part: 'Discord post',
      },
    });
  });

  it('gives up with an error and posts nothing when Twitch never makes the clip', async () => {
    const publish = vi.fn();
    await expect(
      announceClip(
        { clips: { getClipById: vi.fn().mockResolvedValue(null) } } as never,
        { publish } as never,
        'abc',
        {},
        {},
        noWait,
      ),
    ).rejects.toThrow(/never finished/);
    expect(publish).not.toHaveBeenCalled();
  });
});
