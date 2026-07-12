import { describe, expect, it } from 'vitest';
import { channelUpdate, cheer, follow, redemptionAdd, subscribe } from './normalize.js';

describe('twitch normalize', () => {
  it('maps a follow event onto a StreamEvent draft', () => {
    const event = {
      userId: 'u1',
      userName: 'someviewer',
      userDisplayName: 'SomeViewer',
      followDate: new Date('2026-01-01T00:00:00.000Z'),
    };
    const draft = follow(event as never);
    expect(draft.platform).toBe('twitch');
    expect(draft.type).toBe('follow');
    expect(draft.source).toEqual({
      userId: 'u1',
      username: 'someviewer',
      displayName: 'SomeViewer',
    });
    expect(draft.data).toEqual({ followedAt: '2026-01-01T00:00:00.000Z' });
    expect(draft.raw).toBe(event);
  });

  it('maps a subscribe event onto a StreamEvent draft', () => {
    const event = {
      userId: 'u2',
      userName: 'subber',
      userDisplayName: 'Subber',
      tier: '2000',
      isGift: false,
    };
    const draft = subscribe(event as never);
    expect(draft.platform).toBe('twitch');
    expect(draft.type).toBe('subscribe');
    expect(draft.source).toEqual({ userId: 'u2', username: 'subber', displayName: 'Subber' });
    expect(draft.data).toEqual({ tier: '2000', isGift: false });
  });

  it('maps a cheer event, preserving bits and message', () => {
    const event = {
      userId: 'u3',
      userName: 'cheerer',
      userDisplayName: 'Cheerer',
      bits: 500,
      message: 'take my bits',
      isAnonymous: false,
    };
    const draft = cheer(event as never);
    expect(draft.type).toBe('cheer');
    expect(draft.source).toEqual({ userId: 'u3', username: 'cheerer', displayName: 'Cheerer' });
    expect(draft.data).toEqual({ bits: 500, message: 'take my bits', isAnonymous: false });
  });

  it('anonymizes the source on an anonymous cheer instead of leaking a real identity', () => {
    const event = {
      userId: 'u3',
      userName: 'cheerer',
      userDisplayName: 'Cheerer',
      bits: 500,
      message: undefined,
      isAnonymous: true,
    };
    const draft = cheer(event as never);
    expect(draft.source).toEqual({ userId: '', username: 'anonymous', displayName: 'Anonymous' });
  });

  it('maps a channel points redemption onto a "redeem" StreamEvent', () => {
    const event = {
      id: 'redemption-1',
      userId: 'u4',
      userName: 'redeemer',
      userDisplayName: 'Redeemer',
      rewardId: 'reward-1',
      rewardTitle: 'Highlight My Message',
      rewardCost: 100,
      input: 'hello',
      status: 'fulfilled',
      redemptionDate: new Date('2026-02-01T00:00:00.000Z'),
    };
    const draft = redemptionAdd(event as never);
    expect(draft.type).toBe('redeem');
    expect(draft.data).toEqual({
      redemptionId: 'redemption-1',
      rewardId: 'reward-1',
      rewardTitle: 'Highlight My Message',
      cost: 100,
      userInput: 'hello',
      status: 'fulfilled',
      redeemedAt: '2026-02-01T00:00:00.000Z',
    });
  });

  it('maps a channel.update event onto a "stream.category_change" StreamEvent (backs game-aware counters)', () => {
    const event = {
      broadcasterId: 'b1',
      broadcasterName: 'streamer',
      broadcasterDisplayName: 'Streamer',
      categoryId: '509658',
      categoryName: 'Just Chatting',
    };
    const draft = channelUpdate(event as never);
    expect(draft.platform).toBe('twitch');
    expect(draft.type).toBe('stream.category_change');
    expect(draft.source).toEqual({ userId: 'b1', username: 'streamer', displayName: 'Streamer' });
    expect(draft.data).toEqual({ categoryId: '509658', categoryName: 'Just Chatting' });
  });
});
