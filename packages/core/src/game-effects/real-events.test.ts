/**
 * Payments as the connectors really publish them: the platforms' own message formats go through the
 * real connector code, and the result into the game effects rules.
 */
import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { eventRef, isOld, paymentOf } from './rules.js';

// Not normal imports: the services are built separately from core.
const from = (path: string) => import(new URL(`../../../${path}`, import.meta.url).href);
const { mapLiveChatMessageToEvent } = await from('youtube/src/events.ts');
const { chatDraft } = await from('twitch/src/chat.ts');
const { normalizeGift, normalizeChat } = await from('tiktok/src/normalize.ts');
const { ChatMessage } = await import('@twurple/chat' as string);
const { parseMessage } = await import('ircv3' as string);

/** Every publish gives an event a new id and time, also when it is the same message again. */
const publish = (draft: Omit<StreamEvent, 'id' | 'timestamp'>): StreamEvent => ({
  ...draft,
  id: crypto.randomUUID(),
  timestamp: new Date().toISOString(),
});
const twice = (draft: Omit<StreamEvent, 'id' | 'timestamp'>) => [publish(draft), publish(draft)];

const now = Date.now();
const minutesAgo = (n: number) => new Date(now - n * 60_000).toISOString();
const youtube = (type: string, details: object, publishedAt = minutesAgo(0)) =>
  mapLiveChatMessageToEvent(
    {
      id: 'LCC.EhwKGkNQ',
      snippet: { type, publishedAt, ...details },
      authorDetails: { channelId: 'UC1', displayName: 'Ann' },
    },
    { liveChatId: 'chat', broadcastId: 'b' },
  );

describe('YouTube, which sends up to 75 old messages again after a reconnect', () => {
  const superChat = {
    superChatDetails: { amountMicros: '5000000', currency: 'USD', userComment: 'mob' },
  };
  it.each([
    ['superChatEvent', superChat, 'tip'],
    ['newSponsorEvent', { newSponsorDetails: { memberLevelName: 'x' } }, 'sub'],
    [
      'membershipGiftingEvent',
      { membershipGiftingDetails: { giftMembershipsCount: 5 } },
      'gift_sub',
    ],
  ])('%s keeps its reference', (type, details, method) => {
    const [a, b] = twice(youtube(type, details)).map((e) => paymentOf(e, {}));
    expect(a).toMatchObject({ method, ref: 'youtube:LCC.EhwKGkNQ' });
    expect(b?.ref).toBe(a?.ref);
  });
  it('also for a command, and knows how old it is', () => {
    const text = { textMessageDetails: { messageText: '!effect mob' } };
    const [a, b] = twice(youtube('textMessageEvent', text, minutesAgo(20)));
    expect(a.type).toBe('chat.command');
    expect(eventRef(a)).toBe(eventRef(b));
    expect(isOld(a)).toBe(true);
    expect(isOld(publish(youtube('textMessageEvent', text, minutesAgo(2))))).toBe(false);
  });
});

/** A line as Twitch sends it over IRC, read by Twurple. */
function irc(tags: Record<string, string>, text: string) {
  const all: Record<string, string> = {
    badges: '',
    'display-name': 'Ann',
    id: 'b34ccfc7-4977-403a-8a94-33c6bac34fb8',
    'room-id': '12345678',
    'user-id': '87654321',
    ...tags,
  };
  const joined = Object.entries(all).map(([k, v]) => `${k}=${v}`);
  const line = `@${joined.join(';')} :ann!ann@ann.tmi.twitch.tv PRIVMSG #host :${text}`;
  const message = parseMessage(line, undefined, new Map([['PRIVMSG', ChatMessage]]));
  return chatDraft('ann', text, message);
}

describe('Twitch chat', () => {
  it('uses the message id for bits and for commands', () => {
    const [a, b] = twice(irc({ bits: '100' }, 'cheer100 mob')).map((e) => paymentOf(e, {}));
    expect(a).toMatchObject({ method: 'bits', amount: 100, words: ['mob'] });
    expect(a?.ref).toBe('twitch:b34ccfc7-4977-403a-8a94-33c6bac34fb8');
    expect(b?.ref).toBe(a?.ref);
    expect(eventRef(publish(irc({}, '!effect mob')))).toBe(a?.ref);
  });
  it('marks a message that a Shared Chat copied here, and only that', () => {
    const source = { 'source-id': '4083dadc', 'source-room-id': '999' };
    expect(irc(source, '!effect mob').data).toMatchObject({
      copiedFromRoom: '999',
      sourceMessageId: '4083dadc',
    });
    const own = { 'source-id': 'b34ccfc7', 'source-room-id': '12345678' };
    expect(irc(own, '!effect mob').data).not.toHaveProperty('copiedFromRoom');
    expect(irc({}, 'hi').data).not.toHaveProperty('copiedFromRoom');
  });
});

describe('the other ids', () => {
  const event = (platform: string, type: string, data: object) =>
    publish({ platform, type, data, source: {} } as unknown as StreamEvent);
  it.each([
    ['an EventSub notification sent again', 'twitch', 'subscribe', { tier: '1000', eventId: 'n1' }],
    ['a PayPal notification', 'paypal', 'donation', { amount: 5, txnId: '61E67681CH3238416' }],
    ['DonorDrive', 'donordrive', 'donation', { amount: 5, donationId: 'FBED1' }],
  ])('%s', (_name, platform, type, data) => {
    const id = Object.values(data).at(-1);
    expect(paymentOf(event(platform, type, data), {})?.ref).toBe(`${platform}:${id}`);
  });
  it('a TikTok gift and chat line, and our own id where TikTok gives none', () => {
    const gift = { user: {}, giftId: '1', giftName: 'Rose', diamondCount: 1, repeatCount: 5 };
    const [a, b] = twice(normalizeGift({ ...gift, msgId: '7123' })).map((e) => paymentOf(e, {}));
    expect([a?.ref, b?.ref]).toEqual(['tiktok:7123', 'tiktok:7123']);
    const chat = publish(normalizeChat({ user: {}, content: '!effect mob', msgId: '7124' }));
    expect(eventRef(chat)).toBe('tiktok:7124');
    const bare = publish(normalizeGift(gift));
    expect(paymentOf(bare, {})?.ref).toBe(`event:${bare.id}`);
  });
  it('counts a Patreon pledge once, not every change to it', () => {
    const pledge = (name: string) =>
      paymentOf(event('patreon', 'subscribe', { amountCents: 500, event: name }), {});
    expect(pledge('members:pledge:create')?.method).toBe('sub');
    expect(pledge('members:pledge:update')).toBeNull();
  });
  it('is old when core itself was away, too', () => {
    expect(isOld({ ...event('kofi', 'donation', {}), timestamp: minutesAgo(9) })).toBe(true);
  });
});
