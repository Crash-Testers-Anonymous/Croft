import { describe, expect, it } from 'vitest';
import { chatMessage, follow, kickUserSource, subscribe, subscribeGift } from './normalize.js';

describe('kickUserSource', () => {
  it('prefers a numeric id, prefixed to avoid colliding with a synthetic id', () => {
    const source = kickUserSource({ id: 42, username: 'alice' });
    expect(source.userId).toBe('kick:42');
  });

  it('falls back to a synthetic id derived from the display name when no id is present', () => {
    const source = kickUserSource({ username: 'alice' });
    expect(source.userId).toMatch(/^anon:/);
  });

  it('prefers displayName/display_name over username for the label', () => {
    expect(kickUserSource({ username: 'alice', display_name: 'Alice!' }).displayName).toBe(
      'Alice!',
    );
  });
});

describe('chatMessage', () => {
  it('normalizes a plain message', () => {
    const draft = chatMessage({ sender: { id: 1, username: 'alice' }, content: 'hello there' });
    expect(draft?.type).toBe('chat.message');
    expect(draft?.data).toEqual({ text: 'hello there' });
  });

  it('parses a leading "!" as a command', () => {
    const draft = chatMessage({ sender: { id: 1, username: 'alice' }, content: '!so bob' });
    expect(draft?.type).toBe('chat.command');
    expect(draft?.data).toEqual({ command: 'so', args: ['bob'], rawText: '!so bob' });
  });

  it('returns null for an empty/whitespace-only message rather than emitting a blank event', () => {
    expect(chatMessage({ sender: { id: 1 }, content: '   ' })).toBeNull();
  });

  it('accepts the "message" field as a fallback for "content"', () => {
    const draft = chatMessage({ sender: { id: 1 }, message: 'fallback text' });
    expect(draft?.data).toEqual({ text: 'fallback text' });
  });
});

describe('follow', () => {
  it('normalizes a follow event', () => {
    const draft = follow({ follower: { id: 7, username: 'bob' } });
    expect(draft.type).toBe('follow');
    expect(draft.source.userId).toBe('kick:7');
  });
});

describe('subscribe', () => {
  it('treats a single-month sub as a regular subscribe', () => {
    const draft = subscribe({ subscriber: { id: 1 }, months: 1 });
    expect(draft.type).toBe('subscribe');
  });

  it('treats a multi-month sub as a milestone', () => {
    const draft = subscribe({ subscriber: { id: 1 }, months: 6 });
    expect(draft.type).toBe('subscribe.milestone');
    expect(draft.data).toEqual({ months: 6 });
  });
});

describe('subscribeGift', () => {
  it('counts giftees when present', () => {
    const draft = subscribeGift({
      gifter: { id: 1 },
      giftees: [{ id: 2 }, { id: 3 }],
    });
    expect(draft.data).toEqual({ count: 2 });
  });

  it('falls back to gifted_usernames length, then defaults to 1', () => {
    expect(subscribeGift({ gifter: { id: 1 }, gifted_usernames: ['a', 'b', 'c'] }).data).toEqual({
      count: 3,
    });
    expect(subscribeGift({ gifter: { id: 1 } }).data).toEqual({ count: 1 });
  });
});
