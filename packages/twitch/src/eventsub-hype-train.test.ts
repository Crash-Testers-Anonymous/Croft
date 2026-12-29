/** Regression: Twitch retired version 1 of the hype train events and refuses to subscribe to it. */
import type { StreamEvent } from '@streamtool/shared';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import { afterEach, expect, it, vi } from 'vitest';

const published: StreamEvent[] = [];
vi.mock('./redis.js', () => ({
  publishEvent: async (_redis: unknown, draft: StreamEvent) => {
    published.push(draft);
  },
}));
const { EventSubClient } = await import('./eventsub.js');

afterEach(() => vi.restoreAllMocks());

it('subscribes to version 2 only and publishes begin, end and cooldown', () => {
  const v1 = [
    vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainBegin'),
    vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainProgress'),
    vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainEnd'),
  ];
  const begin = vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainBeginV2');
  const progress = vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainProgressV2');
  const end = vi.spyOn(EventSubWsListener.prototype, 'onChannelHypeTrainEndV2');

  new EventSubClient({} as never, {} as never, '1', '1');

  for (const old of v1) expect(old).not.toHaveBeenCalled();
  expect(progress).toHaveBeenCalledTimes(1);

  const train = {
    id: 't1',
    broadcasterId: '1',
    broadcasterName: 'streamer',
    broadcasterDisplayName: 'Streamer',
    level: 2,
    total: 700,
    topContributors: [],
    startDate: new Date(0),
  };
  begin.mock.calls[0][1]({ ...train, progress: 200, goal: 1000, expiryDate: new Date(1) } as never);
  end.mock.calls[0][1]({ ...train, cooldownEndDate: new Date(2) } as never);
  expect(published.map((e) => e.type)).toEqual([
    'hypetrain.begin',
    'hypetrain.end',
    'hypetrain.cooldown',
  ]);
  expect(published[0].data).toMatchObject({ level: 2, total: 700, progress: 200, goal: 1000 });
});
