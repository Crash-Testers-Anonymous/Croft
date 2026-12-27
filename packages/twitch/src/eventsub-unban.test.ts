import { chatRemoval, type StreamEvent } from '@streamtool/shared';
import type { EventSubChannelUnbanEvent } from '@twurple/eventsub-base';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import { afterEach, expect, it, vi } from 'vitest';

const published: StreamEvent[] = [];
vi.mock('./redis.js', () => ({
  publishEvent: async (_redis: unknown, draft: StreamEvent) => {
    published.push(draft);
  },
}));
const { EventSubClient } = await import('./eventsub.js');

const lifted = {
  userId: '7',
  userName: 'vee',
  userDisplayName: 'Vee',
  moderatorId: '1',
  moderatorName: 'mod',
} as EventSubChannelUnbanEvent;

/** Connects with these scopes, lifts a ban, and returns what was published. */
function unbanWith(scopes: string[]): StreamEvent[] {
  published.length = 0;
  const register = vi.spyOn(EventSubWsListener.prototype, 'onChannelUnban');
  const bans = vi.spyOn(EventSubWsListener.prototype, 'onChannelBan');
  new EventSubClient({} as never, {} as never, '1', '1', (scope) => scopes.includes(scope));
  expect(bans).not.toHaveBeenCalled(); // bans come from chat
  for (const [, handler] of register.mock.calls) handler(lifted);
  return published;
}
afterEach(() => vi.restoreAllMocks());

it('publishes one event for one unban', () => {
  const events = unbanWith(['channel:moderate']);
  expect(events).toMatchObject([{ type: 'unban', platform: 'twitch', source: { userId: '7' } }]);
  expect(chatRemoval(events[0])).toBeNull(); // takes nothing off the highlight or the chat boxes
});

it('does not subscribe without the scope', () => {
  expect(unbanWith([])).toEqual([]);
});
