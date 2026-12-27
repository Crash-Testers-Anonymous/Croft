import { describe, expect, it } from 'vitest';
import {
  chatRemoval,
  cleanChatText,
  parsePixelArgs,
  parseToyParams,
} from './chat-features.js';
import type { StreamEvent } from './types.js';

const event = (type: string, data: Record<string, unknown>, userId = 'u1'): StreamEvent => ({
  id: 'e',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: type as StreamEvent['type'],
  source: { userId, username: 'bob', displayName: 'Bob' },
  data,
});

describe('chatRemoval', () => {
  it('names the single message a deletion removes, for Twitch and YouTube keys', () => {
    expect(chatRemoval(event('message.delete', { messageId: 'm1' }, ''))).toEqual({
      platform: 'twitch',
      messageId: 'm1',
    });
    expect(chatRemoval(event('message.delete', { deletedMessageId: 'm2' }))).toEqual({
      platform: 'twitch',
      messageId: 'm2',
    });
  });

  it('names the viewer a ban or timeout removes', () => {
    expect(chatRemoval(event('timeout', { durationSeconds: 60 }))).toEqual({
      platform: 'twitch',
      userId: 'u1',
    });
    expect(chatRemoval(event('ban', {}))).toEqual({ platform: 'twitch', userId: 'u1' });
  });

  it('removes a whole platform on a chat clear', () => {
    expect(chatRemoval(event('chat.clear', {}))).toEqual({ platform: 'twitch', all: true });
  });

  it('never widens a removal that does not say what it targets', () => {
    expect(chatRemoval(event('message.delete', {}))).toBeNull();
    expect(chatRemoval(event('ban', {}, ''))).toBeNull();
    expect(chatRemoval(event('chat.message', { messageId: 'm1' }))).toBeNull();
  });
});

describe('cleanChatText', () => {
  it('trims, collapses whitespace, drops control characters and caps the length', () => {
    expect(cleanChatText('  a \u0007\n b  ', 100)).toBe('a b');
    expect(cleanChatText('x'.repeat(20), 5)).toBe('xxxxx');
    expect(cleanChatText(undefined, 5)).toBe('');
  });
});

describe('parsePixelArgs', () => {
  const size = { width: 32, height: 18 };
  it('reads 1-based coordinates and a colour name or hex', () => {
    expect(parsePixelArgs(['1', '1', 'pink'], size)).toEqual({ x: 0, y: 0, colour: '#38bdf8' });
    expect(parsePixelArgs(['32', '18', '#00FF00'], size)).toEqual({
      x: 31,
      y: 17,
      colour: '#00ff00',
    });
  });
  it('rejects anything off the canvas or not a colour', () => {
    for (const args of [
      ['0', '1', 'pink'],
      ['33', '1', 'pink'],
      ['1', '19', 'pink'],
      ['1.5', '1', 'pink'],
      ['1', '1', 'url(x)'],
      ['1', '1', 'constructor'],
      ['1', '1'],
    ]) {
      expect(parsePixelArgs(args, size)).toBeNull();
    }
  });
});

describe('parseToyParams', () => {
  it('rejects an unknown toy', () => {
    expect(parseToyParams({ toy: 'nope' })).toBeNull();
  });
  it('bounds the count and the duration', () => {
    expect(parseToyParams({ toy: 'tomatoes', count: 9999, seconds: 9999 })).toMatchObject({
      toy: 'tomatoes',
      count: 50,
      seconds: 30,
    });
    expect(parseToyParams({ toy: 'roses', count: -1, seconds: 'x' })).toMatchObject({
      count: 1,
      seconds: 6,
    });
  });
});
