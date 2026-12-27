import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import type { ConditionNode } from './conditions.js';
import { isFirstMessage, publishFirstMessage, triggerAcceptsEvent } from './first-message.js';

const event = (type: StreamEvent['type'], first: boolean): StreamEvent => ({
  id: '1',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type,
  source: { userId: 'u', username: 'u', displayName: 'U' },
  data: { text: 'hi', isFirstTimeChatter: first },
});

describe('first message', () => {
  it('is only a flagged chat message or command', () => {
    expect(isFirstMessage(event('chat.message', true))).toBe(true);
    expect(isFirstMessage(event('chat.command', true))).toBe(true);
    expect(isFirstMessage(event('chat.message', false))).toBe(false);
    expect(isFirstMessage(event('chat.first_message', true))).toBe(false);
  });

  it('publishes one chat.first_message and nothing for later messages', async () => {
    const xadd = vi.fn();
    const redis = { xadd } as unknown as Redis;
    await publishFirstMessage(redis, event('chat.message', false));
    expect(xadd).not.toHaveBeenCalled();
    await publishFirstMessage(redis, event('chat.message', true));
    expect(xadd).toHaveBeenCalledOnce();
    expect(JSON.parse(xadd.mock.calls[0][6])).toMatchObject({
      type: 'chat.first_message',
      source: { userId: 'u' },
      data: { text: 'hi' },
    });
  });

  it('does not match triggers that never named it', () => {
    const keyword: ConditionNode = { kind: 'clause', clause: { kind: 'keyword', pattern: 'hi' } };
    const named: ConditionNode = {
      kind: 'clause',
      clause: { kind: 'eventType', values: ['chat.first_message'] },
    };
    expect(triggerAcceptsEvent(undefined, 'chat.first_message')).toBe(false);
    expect(triggerAcceptsEvent(keyword, 'chat.first_message')).toBe(false);
    expect(
      triggerAcceptsEvent({ kind: 'and', children: [named, keyword] }, 'chat.first_message'),
    ).toBe(true);
    expect(triggerAcceptsEvent(undefined, 'chat.message')).toBe(true);
  });
});
