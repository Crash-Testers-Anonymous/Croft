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

function makeEvent(args: string[] = []): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args },
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function lastChatMessage(): string {
  const lastCall = publish.mock.calls.at(-1);
  if (!lastCall) throw new Error('publisher.publish was never called');
  const command = JSON.parse(lastCall[1] as string);
  return command.payload.message;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('quote.command', () => {
  const step = actionStepRegistry.get('quote.command')!;

  it('adds a quote via "!quote add <text>"', async () => {
    vi.spyOn(repo, 'addQuote').mockResolvedValue({ id: 7, text: 'GG' });
    await step.execute(makeContext(makeEvent(['add', 'GG', 'well', 'played'])), {});
    expect(repo.addQuote).toHaveBeenCalledWith(fakeDb, 'GG well played', 'someviewer');
    expect(lastChatMessage()).toBe('Added quote #7.');
  });

  it('replies with usage when "!quote add" has no text', async () => {
    await step.execute(makeContext(makeEvent(['add'])), {});
    expect(lastChatMessage()).toBe('Usage: !quote add <text>');
  });

  it('deletes a quote via "!quote del <id>"', async () => {
    vi.spyOn(repo, 'deleteQuote').mockResolvedValue(true);
    await step.execute(makeContext(makeEvent(['del', '7'])), {});
    expect(repo.deleteQuote).toHaveBeenCalledWith(fakeDb, 7);
    expect(lastChatMessage()).toBe('Deleted quote #7.');
  });

  it('reports "no quote" when deleting a non-existent id', async () => {
    vi.spyOn(repo, 'deleteQuote').mockResolvedValue(false);
    await step.execute(makeContext(makeEvent(['del', '999'])), {});
    expect(lastChatMessage()).toBe('No quote #999.');
  });

  it('rejects a non-numeric delete argument with usage', async () => {
    await step.execute(makeContext(makeEvent(['del', 'abc'])), {});
    expect(lastChatMessage()).toBe('Usage: !quote del <number>');
  });

  it('fetches a specific quote by number with bare "!quote <id>"', async () => {
    vi.spyOn(repo, 'getQuoteById').mockResolvedValue({ id: 3, text: 'nice' });
    await step.execute(makeContext(makeEvent(['3'])), {});
    expect(repo.getQuoteById).toHaveBeenCalledWith(fakeDb, 3);
    expect(lastChatMessage()).toBe('Quote #3: nice');
  });

  it('fetches a random quote with bare "!quote"', async () => {
    vi.spyOn(repo, 'getRandomQuote').mockResolvedValue({ id: 1, text: 'random one' });
    await step.execute(makeContext(makeEvent([])), {});
    expect(repo.getRandomQuote).toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Quote #1: random one');
  });

  it('replies with a helpful message when there are no quotes yet', async () => {
    vi.spyOn(repo, 'getRandomQuote').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('No quotes yet — add one with !quote add <text>');
  });

  it('reports "no quote #N" when a specific requested id does not exist', async () => {
    vi.spyOn(repo, 'getQuoteById').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['42'])), {});
    expect(lastChatMessage()).toBe('No quote #42.');
  });
});
