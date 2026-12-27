import type { Platform, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendChatMessage } from './builtin/shared.js';
import { registerDispatchSteps } from './dispatch.js';
import { actionStepRegistry } from './registry.js';

const sent: { target: string; type: string }[] = [];
const publisher = {
  publish: async (_channel: string, message: string) => sent.push(JSON.parse(message)),
} as unknown as Redis;
const event = (platform: Platform) =>
  ({ id: 'e', platform, type: 'chat.message', source: {}, data: {} }) as unknown as StreamEvent;

describe('Kick', () => {
  beforeAll(() => registerDispatchSteps(publisher));

  it('gets chat replies', async () => {
    sent.length = 0;
    await sendChatMessage(publisher, undefined, event('kick'), 'hi');
    expect(sent).toMatchObject([{ target: 'kick', type: 'chat.send' }]);
  });

  it('reports a moderation step as failed, because its connector cannot do it', async () => {
    sent.length = 0;
    const step = actionStepRegistry.get('mod.timeout')!;
    const run = (platform: Platform) =>
      step.execute({ event: event(platform) } as never, { userId: '1' });
    expect(await run('kick')).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
    expect(await run('twitch')).toMatchObject({ ok: true });
  });
});
