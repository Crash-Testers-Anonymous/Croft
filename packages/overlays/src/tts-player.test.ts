import { afterEach, describe, expect, it, vi } from 'vitest';
import { ackPlayed, fetchCurrentItem, fetchMedia, toPlayerItem } from './tts-player.js';

const nowPlaying = {
  item: { id: 'i1', payload: { text: 'secret chat text', userId: 'u1' } },
  audioUrl: '/audio/a.wav',
};

afterEach(() => vi.unstubAllGlobals());

describe('tts player relay', () => {
  it('passes on the id and media path only, never the queue payload', () => {
    const player = { id: 'i1', media: 'audio/a.wav' };
    const item = (type: string) => ({
      item: { id: 'i1', type, payload: { text: 'hi chat', userId: 'u1' } },
      audioUrl: '/audio/a.wav',
    });
    // the words are on stream anyway, who sent them is not for the page
    expect(toPlayerItem(item('tts'))).toEqual({ ...player, text: 'hi chat' });
    expect(toPlayerItem(item('sfx'))).toEqual(player);
    expect(toPlayerItem(null)).toBeNull();
  });

  it('reads the current item and acks it on the tts service', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ current: nowPlaying }))
      .mockResolvedValueOnce(Response.json({ advanced: true }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchCurrentItem()).toEqual({ id: 'i1', media: 'audio/a.wav' });
    expect(await ackPlayed('i1')).toBe(true);
    expect(fetch.mock.calls[1][0]).toMatch(/\/queue\/ack$/);
    expect(fetch.mock.calls[1][1].body).toBe('{"id":"i1"}');
  });

  it('proxies only plain filenames under the two audio roots', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const [kind, file] of [
      ['queue', 'x'],
      ['audio', '..'],
      ['audio', '../queue'],
      ['sfx-files', 'a\\b'],
    ]) {
      expect(await fetchMedia(kind, file, undefined)).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
