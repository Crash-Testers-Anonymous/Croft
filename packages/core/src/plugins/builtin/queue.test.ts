// Same fakeDb/fakePublisher/makeEvent/makeContext/lastChatMessage harness shape as
// builtin.test.ts (the shared big test file) — but registerBuiltinSteps is already called once
// globally by that file's own import when both run in the same vitest worker, so re-registering
// here just overwrites the same registry entries with identical instances; harmless, and keeps
// this test file runnable standalone too (matches automod.ts's own precedent of a dedicated
// queue.test.ts alongside the shared builtin.test.ts, rather than folding these into the giant
// shared file).
import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent, UserLevel } from '@streamtool/shared';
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
    platform: 'tiktok',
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

function lastChatMessage(): string {
  const lastCall = publish.mock.calls.at(-1);
  if (!lastCall) throw new Error('publisher.publish was never called');
  const command = JSON.parse(lastCall[1] as string);
  return command.payload.message;
}

function queueEntry(overrides: Partial<repo.QueueEntry> = {}): repo.QueueEntry {
  return {
    id: 1,
    platform: 'tiktok',
    userId: 'u1',
    username: 'someviewer',
    displayName: 'SomeViewer',
    joinedAt: new Date(),
    ...overrides,
  };
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('queue.join', () => {
  const step = actionStepRegistry.get('queue.join')!;

  it('joins successfully and reports position', async () => {
    vi.spyOn(repo, 'joinQueue').mockResolvedValue({ ok: true, position: 3 });
    vi.spyOn(repo, 'listQueue').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're in the queue at position 3!");
  });

  it('replies "queue is full" when the queue is at capacity', async () => {
    vi.spyOn(repo, 'joinQueue').mockResolvedValue({ ok: false, error: 'full' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('someviewer, the queue is full. Try again later.');
  });

  it('tells an already-queued viewer their existing position instead of re-joining', async () => {
    vi.spyOn(repo, 'joinQueue').mockResolvedValue({ ok: false, error: 'already-queued' });
    vi.spyOn(repo, 'getQueuePosition').mockResolvedValue(2);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're already in the queue at position 2.");
  });

  it('pushes an overlay.trigger with the exact {overlay, type, data} shape on a successful join', async () => {
    vi.spyOn(repo, 'joinQueue').mockResolvedValue({ ok: true, position: 1 });
    vi.spyOn(repo, 'listQueue').mockResolvedValue([queueEntry()]);
    await step.execute(makeContext(makeEvent()), {});
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    const trigger = commands.find((c) => c.type === 'overlay.trigger');
    expect(trigger).toBeDefined();
    expect(trigger.payload).toMatchObject({
      overlay: 'queue',
      type: 'queue.update',
      data: { entries: [{ username: 'SomeViewer', position: 1 }] },
    });
  });
});

describe('queue.position', () => {
  const step = actionStepRegistry.get('queue.position')!;

  it("reports the caller's own position", async () => {
    vi.spyOn(repo, 'getQueuePosition').mockResolvedValue(5);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're at position 5 in the queue.");
  });

  it('tells the caller they are not in the queue', async () => {
    vi.spyOn(repo, 'getQueuePosition').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe(
      "someviewer, you're not in the queue. Type !join to get in line.",
    );
  });
});

describe('queue.manage', () => {
  const step = actionStepRegistry.get('queue.manage')!;

  function eventWithArgs(args: string[], userLevel?: UserLevel) {
    return makeEvent({ data: { args, userLevel } });
  }

  it("bare !queue (no args) shows the caller's own position, like !position", async () => {
    vi.spyOn(repo, 'getQueuePosition').mockResolvedValue(4);
    await step.execute(makeContext(eventWithArgs([])), {});
    expect(lastChatMessage()).toBe("someviewer, you're at position 4 in the queue.");
  });

  it('!queue list is usable by anyone (not mod-gated)', async () => {
    vi.spyOn(repo, 'listQueue').mockResolvedValue([
      queueEntry({ id: 1, username: 'alice', displayName: null }),
      queueEntry({ id: 2, username: 'bob', displayName: null }),
    ]);
    await step.execute(makeContext(eventWithArgs(['list'], 'everyone')), {});
    expect(lastChatMessage()).toBe('Queue: 1. alice 2. bob');
  });

  it('!queue list reports an empty queue', async () => {
    vi.spyOn(repo, 'listQueue').mockResolvedValue([]);
    await step.execute(makeContext(eventWithArgs(['list'])), {});
    expect(lastChatMessage()).toBe('The queue is empty.');
  });

  it('rejects !queue next from a non-mod', async () => {
    const popSpy = vi.spyOn(repo, 'popNextInQueue');
    await step.execute(makeContext(eventWithArgs(['next'], 'everyone')), {});
    expect(popSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Only mods can do that.');
  });

  it('rejects !queue remove from a non-mod', async () => {
    const removeSpy = vi.spyOn(repo, 'removeFromQueue');
    await step.execute(makeContext(eventWithArgs(['remove', 'alice'], 'everyone')), {});
    expect(removeSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Only mods can do that.');
  });

  it('rejects !queue clear from a non-mod', async () => {
    const clearSpy = vi.spyOn(repo, 'clearQueue');
    await step.execute(makeContext(eventWithArgs(['clear'], 'everyone')), {});
    expect(clearSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Only mods can do that.');
  });

  it('rejects !queue max from a non-mod', async () => {
    const updateSpy = vi.spyOn(repo, 'updateQueueConfig');
    await step.execute(makeContext(eventWithArgs(['max', '30'], 'everyone')), {});
    expect(updateSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Only mods can do that.');
  });

  it('!queue next pops and announces the next person for a mod', async () => {
    vi.spyOn(repo, 'popNextInQueue').mockResolvedValue(
      queueEntry({ username: 'alice', displayName: 'Alice' }),
    );
    vi.spyOn(repo, 'listQueue').mockResolvedValue([]);
    await step.execute(makeContext(eventWithArgs(['next'], 'moderator')), {});
    expect(lastChatMessage()).toBe('Up next: Alice!');
  });

  it('!queue next reports an empty queue for a mod', async () => {
    vi.spyOn(repo, 'popNextInQueue').mockResolvedValue(null);
    await step.execute(makeContext(eventWithArgs(['next'], 'moderator')), {});
    expect(lastChatMessage()).toBe('The queue is empty.');
  });

  it('!queue remove removes a named viewer for a mod', async () => {
    const removeSpy = vi
      .spyOn(repo, 'removeFromQueue')
      .mockResolvedValue([queueEntry({ username: 'alice' })]);
    vi.spyOn(repo, 'listQueue').mockResolvedValue([]);
    await step.execute(makeContext(eventWithArgs(['remove', 'alice'], 'moderator')), {});
    expect(removeSpy).toHaveBeenCalledWith(fakeDb, 'alice');
    expect(lastChatMessage()).toBe('Removed alice from the queue.');
  });

  it('!queue remove reports when the named viewer is not queued', async () => {
    vi.spyOn(repo, 'removeFromQueue').mockResolvedValue([]);
    await step.execute(makeContext(eventWithArgs(['remove', 'alice'], 'moderator')), {});
    expect(lastChatMessage()).toBe("alice isn't in the queue.");
  });

  it('!queue clear wipes the queue for a mod', async () => {
    const clearSpy = vi.spyOn(repo, 'clearQueue').mockResolvedValue(5);
    vi.spyOn(repo, 'listQueue').mockResolvedValue([]);
    await step.execute(makeContext(eventWithArgs(['clear'], 'broadcaster')), {});
    expect(clearSpy).toHaveBeenCalledWith(fakeDb);
    expect(lastChatMessage()).toBe('Queue cleared.');
  });

  it('!queue max updates the configured max size for a mod', async () => {
    const updateSpy = vi
      .spyOn(repo, 'updateQueueConfig')
      .mockResolvedValue({ id: 1, maxSize: 30, updatedAt: new Date() });
    await step.execute(makeContext(eventWithArgs(['max', '30'], 'moderator')), {});
    expect(updateSpy).toHaveBeenCalledWith(fakeDb, { maxSize: 30 });
    expect(lastChatMessage()).toBe('Queue max size set to 30.');
  });

  it('!queue max rejects a non-numeric value', async () => {
    await step.execute(makeContext(eventWithArgs(['max', 'bogus'], 'moderator')), {});
    expect(lastChatMessage()).toBe('Usage: !queue max <n> — n must be a positive number.');
  });

  it('replies with usage on an unrecognized subcommand', async () => {
    await step.execute(makeContext(eventWithArgs(['bogus'], 'moderator')), {});
    expect(lastChatMessage()).toMatch(/^Usage: !queue/);
  });
});
