/** "!command add lurk" where the seeded !lurk is off has to say what to do. */
import { describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as Array<{ payload: { message: string } }>);
vi.mock('./redis.js', async (original) => ({
  ...(await original<typeof import('./redis.js')>()),
  publishCommand: async (_p: unknown, command: (typeof sent)[number]) => sent.push(command),
}));
vi.mock('./repo.js', async (original) => ({
  ...(await original<typeof import('./repo.js')>()),
  loadAllEventActionsWithTriggers: async () => [
    {
      id: 1,
      name: '!lurk',
      enabled: false,
      trigger: {
        conditionTree: {
          kind: 'and',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
            { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: 'lurk' } },
          ],
        },
      },
    },
  ],
}));

import { registerCommandManageStep } from './plugins/builtin/command-manage.js';
import { actionStepRegistry } from './plugins/registry.js';

describe('command.manage add over a command that is off', () => {
  it('offers turning it on or replacing it', async () => {
    registerCommandManageStep({ db: {} as never, publisher: {} as never, wsBroadcast: () => {} });
    await actionStepRegistry.get('command.manage')!.execute(
      {
        event: {
          platform: 'twitch',
          type: 'chat.command',
          source: { userId: '1', username: 'mod', displayName: 'Mod' },
          data: { command: 'command', args: ['add', 'lurk', 'bye'] },
        },
      } as never,
      {},
    );
    expect(sent[0].payload.message).toContain('!command enable lurk');
    expect(sent[0].payload.message).toContain('replace');
  });
});
