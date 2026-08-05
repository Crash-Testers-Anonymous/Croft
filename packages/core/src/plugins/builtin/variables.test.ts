// Same fakeDb/fakePublisher/makeEvent/makeContext/lastChatMessage harness shape as
// queue.test.ts/automod.test.ts — see queue.test.ts's own comment for why registerBuiltinSteps
// being called multiple times across sibling test files in the same vitest worker is harmless
// (it just re-registers identical instances into the shared actionStepRegistry).
import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: {},
    ...overrides,
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return {
    event,
    getVariable: vi.fn(),
    setVariable: vi.fn(),
    emit: vi.fn(),
    log: vi.fn(),
  };
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('variable.get', () => {
  const step = actionStepRegistry.get('variable.get')!;

  it('defaults to global scope and returns the stored value', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue('hello');
    const result = await step.execute(makeContext(makeEvent()), { key: 'greeting' });
    expect(repo.getVariable).toHaveBeenCalledWith(fakeDb, 'global', 'greeting', undefined);
    expect(result).toEqual({ ok: true, output: 'hello' });
  });

  it('passes the event source userId when scope is "user"', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(42);
    await step.execute(makeContext(makeEvent()), { scope: 'user', key: 'score' });
    expect(repo.getVariable).toHaveBeenCalledWith(fakeDb, 'user', 'score', 'u1');
  });
});

describe('variable.set', () => {
  const step = actionStepRegistry.get('variable.set')!;

  it('stores a global value by default', async () => {
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    const result = await step.execute(makeContext(makeEvent()), { key: 'greeting', value: 'hi' });
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'global', 'greeting', 'hi', undefined);
    expect(result).toEqual({ ok: true });
  });

  it('stores a per-user value scoped to the event source', async () => {
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent()), { scope: 'user', key: 'score', value: 10 });
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'user', 'score', 10, 'u1');
  });
});
