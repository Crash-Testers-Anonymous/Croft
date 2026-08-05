import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { generateCommentary } from './commentary.js';
import type { RespondDeps } from './respond.js';
import * as respond from './respond.js';
import { fakeEvent, fakePersona } from './test-helpers.js';

function fakeDeps(): RespondDeps {
  return {
    db: {} as RespondDeps['db'],
    publisher: {} as Redis,
    engine: { checkHealth: vi.fn(), chat: vi.fn() },
  };
}

describe('generateCommentary', () => {
  it('describes a raid event, generates text, and dispatches the reply', async () => {
    const generateOnly = vi
      .spyOn(respond, 'generateOnly')
      .mockResolvedValue('LETS GOOO raid hype!');
    const dispatchReply = vi.spyOn(respond, 'dispatchReply').mockResolvedValue();
    const persona = fakePersona({ id: 3 });
    const event = fakeEvent({
      type: 'raid',
      platform: 'twitch',
      source: { userId: 'u9', username: 'raider', displayName: 'RaiderName' },
      data: { viewerCount: 50 },
    });

    await generateCommentary(fakeDeps(), persona, event);

    expect(generateOnly).toHaveBeenCalledTimes(1);
    const [, , prompt] = generateOnly.mock.calls[0];
    expect(prompt).toContain('RaiderName is raiding the channel with 50 viewers.');

    expect(dispatchReply).toHaveBeenCalledWith(
      expect.anything(),
      persona,
      'LETS GOOO raid hype!',
      'twitch',
    );
  });

  it('falls back to username when displayName is empty', async () => {
    const generateOnly = vi.spyOn(respond, 'generateOnly').mockResolvedValue('nice follow!');
    vi.spyOn(respond, 'dispatchReply').mockResolvedValue();
    const event = fakeEvent({
      type: 'follow',
      source: { userId: 'u1', username: 'someviewer', displayName: '' },
    });

    await generateCommentary(fakeDeps(), fakePersona(), event);

    const [, , prompt] = generateOnly.mock.calls[0];
    expect(prompt).toContain('someviewer just followed the channel.');
  });

  it('describes every known event type distinctly', async () => {
    vi.spyOn(respond, 'dispatchReply').mockResolvedValue();
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['subscribe', { tier: 2 }, 'just subscribed at tier 2'],
      ['subscribe.gift', { count: 3 }, 'gifted 3 sub(s)'],
      ['subscribe.milestone', { months: 12 }, '12-month sub anniversary'],
      ['host', {}, 'is hosting the channel'],
      ['cheer', { bits: 500 }, 'cheered 500 bits'],
      ['superchat', { amount: '$5', message: 'hi' }, 'sent a superchat of $5: "hi"'],
      ['donation', { amount: '$10' }, 'donated $10'],
      ['gift', { giftName: 'Sub Badge' }, 'sent a gift: Sub Badge'],
      ['redeem', { rewardTitle: 'Hydrate' }, 'redeemed "Hydrate"'],
      ['some.unknown.type', {}, 'Event "some.unknown.type" happened'],
    ];

    for (const [type, data, expected] of cases) {
      const generateOnly = vi.spyOn(respond, 'generateOnly').mockResolvedValue('ok');
      await generateCommentary(fakeDeps(), fakePersona(), fakeEvent({ type: type as never, data }));
      const [, , prompt] = generateOnly.mock.calls.at(-1)!;
      expect(prompt).toContain(expected);
    }
  });

  it('logs and does not dispatch when the model call throws', async () => {
    vi.spyOn(respond, 'generateOnly').mockRejectedValue(new Error('model down'));
    const dispatchReply = vi.spyOn(respond, 'dispatchReply').mockResolvedValue();

    await generateCommentary(fakeDeps(), fakePersona(), fakeEvent({ type: 'raid' }));

    expect(dispatchReply).not.toHaveBeenCalled();
  });
});
