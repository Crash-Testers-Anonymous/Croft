/** Discord mirror queue (STREAM-40) against real Postgres; Discord is a fake instance. */
import { schema } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import type { LoadedIntegration } from '../src/registry.js';
import { createMirror, MAX_QUEUED } from '../src/social/mirror.js';

const T0 = new Date('2026-03-01T18:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const send = vi.fn();
let discord: LoadedIntegration;
let n = 0;

function event(type: string, text = 'hi', when = T0): StreamEvent {
  n++;
  return {
    id: `e${n}`,
    timestamp: when.toISOString(),
    platform: 'twitch',
    type,
    source: { userId: 'u', username: 'viewer', displayName: 'Viewer' },
    data: { text },
  } as StreamEvent;
}

describe('discord mirror (real Postgres)', () => {
  let testDb: TestDatabase;
  const queued = () => testDb.db.select().from(schema.discordMirrorLines);

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.db.delete(schema.discordMirrorLines);
    send.mockReset().mockResolvedValue({ ok: true });
    discord = {
      name: 'discord',
      commandTypes: [],
      enabled: true,
      configRef: { mirrorChannelId: '42' },
      instance: { handleCommand: send } as never,
    };
  });

  it('does nothing until a channel is chosen', async () => {
    discord.configRef = {};
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(event('chat.message'), T0);
    await mirror.flush(T0);
    expect(await queued()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('batches lines into one message and sends them once', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(event('chat.message', 'one'), T0);
    await mirror.add(event('chat.message', 'two'), T0);
    await mirror.flush(at(1));
    await mirror.flush(at(4));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('discord.send', {
      channelId: '42',
      mirror: true,
      message: '[Twitch] **Viewer:** one\n[Twitch] **Viewer:** two',
    });
  });

  it('records a ban reported twice only once, and ignores redelivery and old events', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(event('ban'), T0);
    await mirror.add(event('ban'), at(2));
    const chat = event('chat.message');
    await mirror.add(chat, T0);
    await mirror.add(chat, T0);
    await mirror.add(event('chat.message', 'old'), at(3600));
    expect(await queued()).toHaveLength(2);
  });

  it('waits as long as Discord asks, then sends the same lines', async () => {
    send.mockResolvedValueOnce({ ok: false, error: '429', output: { retryAfterMs: 60_000 } });
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(event('chat.message'), T0);
    await mirror.flush(at(1));
    await mirror.flush(at(30));
    expect(send).toHaveBeenCalledTimes(1);
    await mirror.flush(at(62));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('drops the oldest lines of a flood and says so, within one message', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    await testDb.db.insert(schema.discordMirrorLines).values(
      Array.from({ length: MAX_QUEUED + 5 }, (_, i) => ({
        eventId: `f${i}`,
        line: `line ${i}`,
        createdAt: T0,
      })),
    );
    await mirror.flush(at(1));
    const { message } = (send.mock.calls[0] ?? [])[1] as { message: string };
    expect(message.startsWith('_5 older lines skipped_\nline 5\n')).toBe(true);
    expect(message.length).toBeLessThanOrEqual(2000);
  });
});
