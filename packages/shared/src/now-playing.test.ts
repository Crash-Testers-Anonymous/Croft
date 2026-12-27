import { describe, expect, it } from 'vitest';
import {
  parseListenBrainzSubmit,
  parsePostedTrack,
  parseSpotify,
  parseSubsonicNowPlaying,
  trackTtlMs,
} from './now-playing.js';

describe('posted tracks', () => {
  it('reads the simple and the Tuna shape', () => {
    expect(
      parsePostedTrack({ title: ' A\u0000B ', artist: 'x', cover: 'javascript:alert(1)' }),
    ).toMatchObject({ title: 'A B', artist: 'x', coverUrl: '', source: 'api' });
    expect(
      parsePostedTrack({ data: { title: 't', artists: ['a', 'b'], status: 'playing' } }),
    ).toMatchObject({ artist: 'a, b', source: 'tuna' });
  });

  it('tells stopped apart from not understood', () => {
    expect(parsePostedTrack({ playing: false })).toBeNull();
    expect(parsePostedTrack({ data: { status: 'paused', title: 't' } })).toBeNull();
    expect(parsePostedTrack({ hello: 1 })).toBeUndefined();
  });
});

describe('other sources', () => {
  it('uses only ListenBrainz "playing now"', () => {
    const payload = [{ track_metadata: { track_name: 't', artist_name: 'a' } }];
    expect(parseListenBrainzSubmit({ listen_type: 'single', payload })).toBeUndefined();
    expect(parseListenBrainzSubmit({ listen_type: 'playing_now', payload })).toMatchObject({
      title: 't',
      artist: 'a',
    });
  });

  it('takes this user’s Subsonic entry and ignores a lingering one', () => {
    const body = (minutesAgo: number) => ({
      'subsonic-response': {
        status: 'ok',
        nowPlaying: {
          entry: [
            { username: 'other', title: 'no' },
            { username: 'Me', title: 'yes', coverArt: 'c1', duration: 200, minutesAgo },
          ],
        },
      },
    });
    const path = (id: string) => `/c/${id}`;
    expect(parseSubsonicNowPlaying(body(1), 'me', path)).toMatchObject({
      title: 'yes',
      coverUrl: '/c/c1',
    });
    expect(parseSubsonicNowPlaying(body(30), 'me', path)).toBeNull();
  });

  it('reads Spotify and treats paused as nothing', () => {
    const item = { name: 's', artists: [{ name: 'a' }], album: { images: [] } };
    expect(parseSpotify({ is_playing: true, item })).toMatchObject({ title: 's', artist: 'a' });
    expect(parseSpotify({ is_playing: false, item })).toBeNull();
  });

  it('keeps a pushed track about as long as it lasts', () => {
    const t = { title: 't', artist: '', album: '', coverUrl: '', source: 'api' as const };
    expect(trackTtlMs(t, 600_000)).toBe(600_000);
    expect(trackTtlMs({ ...t, durationMs: 100_000, positionMs: 40_000 }, 1)).toBe(70_000);
    // Already over according to the player: gone within seconds.
    expect(trackTtlMs({ ...t, durationMs: 100_000, positionMs: 130_000 }, 1)).toBe(10_000);
  });
});
