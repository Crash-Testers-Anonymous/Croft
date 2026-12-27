import type { ApiClient } from '@twurple/api';
import { describe, expect, it } from 'vitest';
import { getShoutoutInfo } from './api.js';

describe('getShoutoutInfo', () => {
  it('keeps picture and game when the clips call fails', async () => {
    const api = {
      users: {
        getUserByName: async () => ({ id: '1', displayName: 'Pal', profilePictureUrl: 'p' }),
      },
      channels: { getChannelInfoById: async () => ({ gameName: 'Chess' }) },
      clips: {
        getClipsForBroadcaster: async () => {
          throw new Error('clips down');
        },
      },
    } as unknown as ApiClient;
    expect(await getShoutoutInfo(api, 'pal')).toEqual({
      displayName: 'Pal',
      avatarUrl: 'p',
      game: 'Chess',
      clip: null,
    });
  });
});
