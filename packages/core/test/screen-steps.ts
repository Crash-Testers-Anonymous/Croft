/** Shared harness for the screen-game step tests: real Postgres, a publisher that records. */
import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { TestDatabase } from '../../db/test/testcontainer.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';
import { actionStepRegistry } from '../src/plugins/registry.js';

export interface Sent {
  target: string;
  type: string;
  payload: Record<string, unknown>;
}

export function harness(t: TestDatabase) {
  const sent: Sent[] = [];
  const publisher = {
    publish: async (_channel: string, message: string) => {
      sent.push(JSON.parse(message));
      return 1;
    },
  } as unknown as Redis;
  registerBuiltinSteps({ db: t.db, publisher, wsBroadcast: () => {} });

  return {
    sent,
    publisher,
    replies: () => sent.filter((s) => s.type === 'chat.send').map((s) => String(s.payload.message)),
    overlay: (name: string) =>
      sent
        .filter((s) => s.type === 'overlay.trigger' && s.payload.overlay === name)
        .map((s) => s.payload as { type: string; data: Record<string, unknown> }),
    async run(step: string, event: Partial<StreamEvent> & { args?: string[] } = {}) {
      const { args = [], ...rest } = event;
      const impl = actionStepRegistry.get(step);
      if (!impl) throw new Error(`no step ${step}`);
      return impl.execute(
        {
          event: {
            id: 'e',
            timestamp: new Date().toISOString(),
            platform: 'twitch',
            type: 'chat.command',
            source: { userId: 'u1', username: 'viewer1', displayName: 'Viewer1' },
            data: { args },
            ...rest,
          },
          getVariable: async () => null,
          setVariable: async () => {},
          emit: async () => {},
          log: () => {},
        },
        {},
      );
    },
  };
}
