import { describe, expect, it } from 'vitest';
import type { TikTokChatEvent, TikTokUser } from './adapter.js';
import { normalizeChat, normalizeFollow, normalizeGift } from './normalize.js';

const user: TikTokUser = {
  userId: 'u1',
  username: 'someviewer',
  displayName: 'SomeViewer',
};

function chatEvent(content: string): TikTokChatEvent {
  return { user, content };
}

describe('tiktok normalizeChat', () => {
  it('maps a plain message to chat.message with the raw text under data.text — the field Twitch/Kick publish and chat-TTS/AI read', () => {
    const draft = normalizeChat(chatEvent('hello everyone'));
    expect(draft.type).toBe('chat.message');
    expect(draft.data).toEqual({ text: 'hello everyone' });
  });

  it('maps a "!command" message to chat.command with a parsed command/args/rawText — same shape core\'s trigger matching (conditions.ts extractField, field: "command") expects from every platform', () => {
    const draft = normalizeChat(chatEvent('!quote add hello world'));
    expect(draft.type).toBe('chat.command');
    expect(draft.data).toEqual({
      command: 'quote',
      args: ['add', 'hello', 'world'],
      rawText: '!quote add hello world',
    });
  });

  it('parses a bare command with no arguments to an empty args array', () => {
    const draft = normalizeChat(chatEvent('!uptime'));
    expect(draft.data).toEqual({ command: 'uptime', args: [], rawText: '!uptime' });
  });

  it('treats leading/trailing whitespace around "!" as still a command', () => {
    const draft = normalizeChat(chatEvent('  !8ball will I win  '));
    expect(draft.type).toBe('chat.command');
    expect((draft.data as { command: string }).command).toBe('8ball');
  });

  it('does not treat "!" appearing mid-message as a command', () => {
    const draft = normalizeChat(chatEvent('wow!! amazing'));
    expect(draft.type).toBe('chat.message');
  });
});

it("keeps TikTok's message id on gifts and follows", () => {
  const user = { userId: '1', username: 'a', displayName: 'A' };
  const gift = normalizeGift({
    user,
    giftId: '5655',
    giftName: 'Rose',
    diamondCount: 1,
    repeatCount: 1,
    repeatEnd: true,
    groupId: 'g',
    msgId: '7401',
  });
  expect(gift.data.messageId).toBe('7401');
  expect(normalizeFollow({ user, msgId: '7402' }).data.messageId).toBe('7402');
});
