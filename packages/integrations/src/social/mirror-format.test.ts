import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { escapeText, formatLine } from './mirror-format.js';

function event(type: string, data: Record<string, unknown> = {}, platform = 'twitch'): StreamEvent {
  return {
    id: 'e',
    timestamp: new Date().toISOString(),
    platform,
    type,
    source: { userId: 'u', username: 'Viewer', displayName: 'Viewer' },
    data,
  } as StreamEvent;
}

describe('escapeText', () => {
  it('defuses markdown, mentions and masked links, but leaves addresses usable', () => {
    expect(escapeText('**a**\n<@123> [x](https://e.vil)')).toBe(
      '\\*\\*a\\*\\* \\<@123\\> \\[x\\]\\(https://e.vil\\)',
    );
    expect(escapeText('https://a.example/b_c')).toBe('https://a.example/b_c');
    expect(escapeText('x'.repeat(600))).toHaveLength(501);
  });
});

describe('formatLine', () => {
  it('reads chat text from every platform shape', () => {
    for (const data of [{ text: 'hi' }, { message: 'hi' }, { rawText: 'hi' }]) {
      expect(formatLine(event('chat.message', data))?.line).toBe('[Twitch] **Viewer:** hi');
    }
  });

  it('lists money, raids and mod actions', () => {
    expect(formatLine(event('cheer', { bits: 100 }))?.line).toContain('cheered 100 bits');
    expect(formatLine(event('superchat', { amountDisplay: '$5.00' }, 'youtube'))?.line).toContain(
      'Super Chat $5.00',
    );
    expect(formatLine(event('raid', { viewers: 7 }))?.line).toContain('raided with 7 viewers');
    expect(formatLine(event('timeout', { durationSeconds: 60 }))).toEqual({
      line: '⏱️ [Twitch] **Viewer** was timed out for 60s',
      dedupeKey: 'twitch:timeout:viewer',
    });
  });

  it('skips Discord itself, follows and empty messages', () => {
    expect(formatLine(event('chat.message', { text: 'hi' }, 'discord'))).toBeNull();
    expect(formatLine(event('follow'))).toBeNull();
    expect(formatLine(event('chat.message', { text: ' ' }))).toBeNull();
  });
});

it('shows a YouTube temporary ban as a timeout with its length and moderator', () => {
  // What youtube/src/events.ts emits for userBannedEvent; int64 values arrive as strings.
  const event = {
    platform: 'youtube',
    type: 'ban',
    source: { userId: 'UCbad', username: 'Spammer', displayName: 'Spammer' },
    data: { banType: 'temporary', banDurationSeconds: '300', moderatorUsername: 'Mod Person' },
  } as unknown as StreamEvent;
  expect(formatLine(event)?.line).toBe(
    '⏱️ [YouTube] **Spammer** was timed out for 300s by **Mod Person**',
  );
});
