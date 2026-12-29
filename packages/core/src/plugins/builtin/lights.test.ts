import type { Database } from '@streamtool/db';
import type { ActionStepContext } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actionStepRegistry } from '../registry.js';
import { registerLightSteps } from './lights.js';

let row: unknown;
const db = {
  select: () => ({ from: () => ({ where: async () => [row] }) }),
} as unknown as Database;
const publish = vi.fn().mockResolvedValue(1);
registerLightSteps({ db, publisher: { publish } as unknown as Redis, wsBroadcast: vi.fn() });

const run = (args: string[]) =>
  actionStepRegistry.get('lights.colour')!.execute(
    {
      event: { platform: 'twitch', data: { args } },
    } as unknown as ActionStepContext,
    {},
  );

beforeEach(() => {
  publish.mockClear();
  row = { enabled: true, config: { entities: ['light.desk'] } };
});

describe('lights.colour', () => {
  it('is silent until lights are set up', async () => {
    row = undefined;
    await run(['red']);
    row = { enabled: false, config: { entities: ['light.desk'] } };
    await run(['nonsense']);
    expect(publish).not.toHaveBeenCalled();
  });

  it('sends a real colour on and explains a wrong one', async () => {
    await run(['hot', 'pink']);
    expect(JSON.parse(publish.mock.calls[0]?.[1])).toMatchObject({
      target: 'integrations',
      payload: { colour: '#ff1aa0' },
    });
    await run(['nonsense']);
    expect(JSON.parse(publish.mock.calls[1]?.[1]).payload.message).toContain('Usage');
  });
});
