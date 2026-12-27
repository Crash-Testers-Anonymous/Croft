import type { ActionStepContext } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { actionStepRegistry } from '../registry.js';
import { registerEffectSteps } from './effects.js';

const publish = vi.fn();
registerEffectSteps({
  db: {} as never,
  publisher: { publish } as unknown as Redis,
  wsBroadcast: () => {},
});

const context = {
  event: {
    platform: 'twitch',
    source: { userId: 'u1' },
    data: { rawText: '!kappagen Kappa', userLevel: 'vip', emoteOffsets: { '25': ['10-14'] } },
  },
} as unknown as ActionStepContext;

const run = (type: string, params: Record<string, unknown> = {}) =>
  actionStepRegistry.get(type)?.execute(context, params);
const sent = () => JSON.parse(publish.mock.lastCall?.[1]).payload;

describe('effect steps', () => {
  it('kappagen sends the message and its emotes to the emote-fx overlay', async () => {
    expect(await run('fx.kappagen')).toEqual({ ok: true });
    expect(sent()).toMatchObject({
      overlay: 'emote-fx',
      type: 'fx.start',
      data: { effect: 'kappagen', text: '!kappagen Kappa', userId: 'u1', userLevel: 'vip' },
    });
  });

  it('fx.start takes the effect and caps the seconds', async () => {
    await run('fx.start', { effect: 'hearts', seconds: 500 });
    expect(sent().data).toMatchObject({ effect: 'hearts', seconds: 30 });
  });

  it('refuses an unknown effect without publishing', async () => {
    publish.mockClear();
    expect(await run('fx.start', { effect: 'nuke' })).toMatchObject({ ok: false });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('shoutout.card', () => {
  const step = (event: object, params: Record<string, unknown> = {}) =>
    actionStepRegistry
      .get('shoutout.card')
      ?.execute({ event } as unknown as ActionStepContext, params);
  const chat = { platform: 'twitch', type: 'chat.command', source: {}, data: { args: ['@Pal'] } };

  it('takes the name from the command or the params', async () => {
    await step(chat);
    expect(sent()).toEqual({ platform: 'twitch', login: 'Pal' });
    await step(chat, { user: 'other' });
    expect(sent().login).toBe('other');
  });

  it('takes the raider on a raid, and refuses with no name', async () => {
    await step({
      platform: 'twitch',
      type: 'raid',
      source: { username: 'r', userId: '9' },
      data: {},
    });
    expect(sent()).toMatchObject({ login: 'r', userId: '9' });
    expect(await step({ ...chat, data: {} })).toMatchObject({ ok: false });
  });
});
