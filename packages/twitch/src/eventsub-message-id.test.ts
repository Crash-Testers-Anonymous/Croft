import { EventSubWsListener } from '@twurple/eventsub-ws';
import { describe, expect, it, vi } from 'vitest';
import { trackMessageId } from './eventsub-id.js';

const published: { data: Record<string, unknown> }[] = [];
vi.mock('./redis.js', () => ({
  publishEvent: async (_redis: unknown, draft: { data: Record<string, unknown> }) => {
    published.push(draft);
  },
}));

const { EventSubClient } = await import('./eventsub.js');

describe('EventSub message id', () => {
  it('is put on the event, and Twurple still has the method it hooks', () => {
    const listener = {
      _handleSingleEventPayload(subscription: () => void) {
        subscription();
      },
    };
    const messageId = trackMessageId(listener as never);
    const client = Object.assign(Object.create(EventSubClient.prototype), { messageId });
    const follow = () => client.publish({ data: { followedAt: 'x' } });
    (listener._handleSingleEventPayload as (...args: unknown[]) => void)(follow, {}, 'msg-1');
    expect(published).toEqual([{ data: { followedAt: 'x', eventId: 'msg-1' } }]);
    expect(
      (EventSubWsListener.prototype as unknown as Record<string, unknown>)
        ._handleSingleEventPayload,
    ).toBeTypeOf('function');
  });
});
