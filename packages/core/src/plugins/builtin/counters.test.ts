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

function makeEvent(): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: {},
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function lastChatMessage(): string {
  const chatCall = [...publish.mock.calls]
    .reverse()
    .find((call) => (JSON.parse(call[1] as string) as { type: string }).type === 'chat.send');
  if (!chatCall) throw new Error('no chat.send command was published');
  return (JSON.parse(chatCall[1] as string) as { payload: { message: string } }).payload.message;
}

function overlayTriggerPayload(): unknown {
  const overlayCall = [...publish.mock.calls]
    .reverse()
    .find((call) => (JSON.parse(call[1] as string) as { type: string }).type === 'overlay.trigger');
  return overlayCall
    ? (JSON.parse(overlayCall[1] as string) as { payload: unknown }).payload
    : undefined;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('counter.increment', () => {
  const step = actionStepRegistry.get('counter.increment')!;

  it('increments by amount, notifies the overlay, and announces the new value', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Deaths', value: 6 });
    await step.execute(makeContext(makeEvent()), { counterId: 1, amount: 1 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 1, 1);
    expect(overlayTriggerPayload()).toMatchObject({
      overlay: 'counter',
      data: { counterId: 1, name: 'Deaths', value: 6 },
    });
    expect(lastChatMessage()).toBe('Deaths: 6');
  });

  it('defaults amount to 1 when not provided', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Deaths', value: 1 });
    await step.execute(makeContext(makeEvent()), { counterId: 1 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 1, 1);
  });

  it('does nothing (no overlay push, no chat message) for an unknown counterId', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue(null);
    const result = await step.execute(makeContext(makeEvent()), { counterId: 999 });
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('counter.decrement', () => {
  const step = actionStepRegistry.get('counter.decrement')!;

  it('negates amount before delegating to adjustCounter', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Lives', value: 2 });
    await step.execute(makeContext(makeEvent()), { counterId: 1, amount: 3 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 1, -3);
    expect(lastChatMessage()).toBe('Lives: 2');
  });
});

describe('counter.reset', () => {
  const step = actionStepRegistry.get('counter.reset')!;

  it('resets to zero and announces it', async () => {
    vi.spyOn(repo, 'resetCounter').mockResolvedValue({ name: 'Deaths', value: 0 });
    await step.execute(makeContext(makeEvent()), { counterId: 1 });
    expect(lastChatMessage()).toBe('Deaths reset to 0.');
  });
});

describe('counter.get', () => {
  const step = actionStepRegistry.get('counter.get')!;

  it('reports the counter name and current value', async () => {
    vi.spyOn(repo, 'getCounter').mockResolvedValue({
      id: 1,
      name: 'Deaths',
      resetOnGameChange: false,
      createdAt: new Date(),
    });
    vi.spyOn(repo, 'getCounterValue').mockResolvedValue(5);
    await step.execute(makeContext(makeEvent()), { counterId: 1 });
    expect(lastChatMessage()).toBe('Deaths: 5');
  });

  it('falls back to "Counter" as the display name when the counter row is missing', async () => {
    vi.spyOn(repo, 'getCounter').mockResolvedValue(null);
    vi.spyOn(repo, 'getCounterValue').mockResolvedValue(0);
    await step.execute(makeContext(makeEvent()), { counterId: 999 });
    expect(lastChatMessage()).toBe('Counter: 0');
  });
});
