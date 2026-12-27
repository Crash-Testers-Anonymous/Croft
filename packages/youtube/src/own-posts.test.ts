import { describe, expect, it } from 'vitest';
import { mapLiveChatMessageToEvent } from './events.js';
import { insertLiveChatMessage } from './youtube-api.js';

const line = (channelId: string) => ({
  id: 'm',
  snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'hi' } },
  authorDetails: { channelId },
});

describe('own posts', () => {
  it('are marked once the posting channel is known', async () => {
    const youtube = {
      liveChatMessages: {
        insert: async () => ({ data: { snippet: { authorChannelId: 'UCbot' } } }),
      },
    };
    await insertLiveChatMessage(youtube as never, 'chat', 'hello');
    expect(mapLiveChatMessageToEvent(line('UCbot'))?.data).toMatchObject({ fromSelf: true });
    expect(mapLiveChatMessageToEvent(line('UCviewer'))?.data).not.toHaveProperty('fromSelf');
  });
});
