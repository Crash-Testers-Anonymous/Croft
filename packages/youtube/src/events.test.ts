import { describe, expect, it } from 'vitest';
import { mapLiveChatMessageToEvent } from './events.js';

function textMessageItem(authorDetails: Record<string, unknown>, text = 'hello') {
  return {
    id: 'msg-1',
    authorDetails: { channelId: 'c1', displayName: 'Someone', ...authorDetails },
    snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: text } },
    // biome-ignore lint/suspicious/noExplicitAny: shaped to just what mapLiveChatMessageToEvent reads
  } as any;
}

describe('mapLiveChatMessageToEvent — userLevel', () => {
  it('resolves the channel owner as broadcaster', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({ isChatOwner: true }));
    expect(event?.data).toMatchObject({ userLevel: 'broadcaster' });
  });

  it('resolves a moderator badge', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({ isChatModerator: true }));
    expect(event?.data).toMatchObject({ userLevel: 'moderator' });
  });

  it('resolves a member (sponsor) badge as subscriber', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({ isChatSponsor: true }));
    expect(event?.data).toMatchObject({ userLevel: 'subscriber' });
  });

  it('defaults to everyone with no special badges', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({}));
    expect(event?.data).toMatchObject({ userLevel: 'everyone' });
  });

  it('carries userLevel on chat.command events too', () => {
    const event = mapLiveChatMessageToEvent(
      textMessageItem({ isChatModerator: true }, '!alerts off'),
    );
    expect(event?.type).toBe('chat.command');
    expect(event?.data).toMatchObject({ userLevel: 'moderator' });
  });
});

describe('mapLiveChatMessageToEvent — names', () => {
  it('uses the name viewers see as username, and the channel ID only as userId', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({ displayName: '@Someone' }));
    expect(event?.source).toMatchObject({ userId: 'c1', username: 'Someone' });
  });

  it('falls back to the channel ID without a name', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({ displayName: '' }));
    expect(event?.source).toMatchObject({ userId: 'c1', username: 'c1' });
  });
});

describe('mapLiveChatMessageToEvent — chat text', () => {
  it('publishes the message under data.text, the field Twitch/Kick use and chat-TTS/AI read', () => {
    const event = mapLiveChatMessageToEvent(textMessageItem({}, 'hello chat'));
    expect(event?.type).toBe('chat.message');
    expect(event?.data).toMatchObject({ text: 'hello chat' });
  });
});

it('names the moderator on a userBannedEvent and a messageDeletedEvent', () => {
  const authorDetails = { channelId: 'UCmod', displayName: 'Mod Person' };
  const ban = mapLiveChatMessageToEvent({
    id: 'x',
    snippet: {
      type: 'userBannedEvent',
      userBannedDetails: {
        banType: 'temporary',
        banDurationSeconds: '300',
        bannedUserDetails: { channelId: 'UCbad', displayName: 'Spammer' },
      },
    },
    authorDetails,
  });
  const removed = mapLiveChatMessageToEvent({
    id: 'y',
    snippet: { type: 'messageDeletedEvent', messageDeletedDetails: { deletedMessageId: 'm1' } },
    authorDetails,
  });
  expect(ban?.data.moderatorUsername).toBe('Mod Person');
  expect(ban?.source.displayName).toBe('Spammer');
  expect(removed?.data).toMatchObject({ deletedMessageId: 'm1', moderatorUsername: 'Mod Person' });
});
