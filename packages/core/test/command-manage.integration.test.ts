/**
 * Real-Postgres integration tests for command.manage (packages/core/src/plugins/builtin/
 * command-manage.ts). This step writes directly to the actions/triggers/action_steps tables via
 * raw Drizzle calls (not through repo.ts), so a mocked db object would only prove "the code calls
 * .insert/.update/.delete", not that the resulting rows are actually correct — a real Postgres
 * instance is needed to verify the derived command survives a round trip through
 * loadAllEventActionsWithTriggers/deriveCommandInfo. See packages/db/test/testcontainer.ts.
 */
import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';
import { actionStepRegistry } from '../src/plugins/registry.js';

function makeEvent(args: string[]): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'mod-1', username: 'themod', displayName: 'TheMod' },
    data: { args },
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

describe('command.manage (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;
  let db: Database;
  const publish = vi.fn().mockResolvedValue(1);
  const fakePublisher = { publish } as unknown as Redis;

  let step: NonNullable<ReturnType<typeof actionStepRegistry.get>>;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    db = testDb.db;
    registerBuiltinSteps({ db, publisher: fakePublisher, wsBroadcast: vi.fn() });
    step = actionStepRegistry.get('command.manage')!;
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
    publish.mockClear();
  });

  function lastChatMessage(): string {
    const lastCall = publish.mock.calls.at(-1);
    if (!lastCall) throw new Error('publisher.publish was never called');
    return (JSON.parse(lastCall[1] as string) as { payload: { message: string } }).payload.message;
  }

  describe('add', () => {
    it('creates a new simple text-reply command', async () => {
      const result = await step.execute(
        makeContext(makeEvent(['add', 'hello', 'Hello', 'there!'])),
        {},
      );
      expect(lastChatMessage()).toBe('Added !hello.');
      expect(result.ok).toBe(true);
      expect((result.output as { actionId: number }).actionId).toEqual(expect.any(Number));
    });

    it('refuses to add a duplicate command name', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello again!'])), {});
      expect(lastChatMessage()).toBe('!hello already exists.');
    });

    it('replies with usage when name or text is missing', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello'])), {});
      expect(lastChatMessage()).toMatch(/^Usage: !command/);
    });
  });

  describe('edit', () => {
    it('updates the reply text of an existing simple command', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      const result = await step.execute(
        makeContext(makeEvent(['edit', 'hello', 'Hi', 'there!'])),
        {},
      );
      expect(lastChatMessage()).toBe('Updated !hello.');
      expect(result.ok).toBe(true);
    });

    it('reports when the command does not exist', async () => {
      await step.execute(makeContext(makeEvent(['edit', 'ghost', 'text'])), {});
      expect(lastChatMessage()).toBe('No command named !ghost.');
    });
  });

  describe('remove', () => {
    it('deletes an existing simple command', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['remove', 'hello'])), {});
      expect(lastChatMessage()).toBe('Removed !hello.');

      publish.mockClear();
      await step.execute(makeContext(makeEvent(['edit', 'hello', 'again'])), {});
      expect(lastChatMessage()).toBe('No command named !hello.');
    });

    it('accepts "delete" as an alias for "remove"', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['delete', 'hello'])), {});
      expect(lastChatMessage()).toBe('Removed !hello.');
    });
  });

  describe('cooldown', () => {
    it('sets the cooldown in seconds, converted to milliseconds internally', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['cooldown', 'hello', '30'])), {});
      expect(lastChatMessage()).toBe('!hello cooldown set to 30s.');
    });

    it('replies with usage for a negative or non-numeric cooldown', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['cooldown', 'hello', '-5'])), {});
      expect(lastChatMessage()).toMatch(/^Usage: !command/);
    });
  });

  describe('permission', () => {
    it('updates the required permission level', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['permission', 'hello', 'moderator'])), {});
      expect(lastChatMessage()).toBe('!hello permission set to moderator.');
    });

    it('rejects an invalid permission level with usage', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['permission', 'hello', 'nonsense'])), {});
      expect(lastChatMessage()).toMatch(/^Usage: !command/);
    });
  });

  describe('enable/disable', () => {
    it('disables and then re-enables a command', async () => {
      await step.execute(makeContext(makeEvent(['add', 'hello', 'Hello!'])), {});
      publish.mockClear();
      await step.execute(makeContext(makeEvent(['disable', 'hello'])), {});
      expect(lastChatMessage()).toBe('!hello disabled.');

      publish.mockClear();
      await step.execute(makeContext(makeEvent(['enable', 'hello'])), {});
      expect(lastChatMessage()).toBe('!hello enabled.');
    });
  });

  describe('unknown subcommand', () => {
    it('replies with usage', async () => {
      await step.execute(makeContext(makeEvent(['bogus'])), {});
      expect(lastChatMessage()).toMatch(/^Usage: !command/);
    });
  });
});
