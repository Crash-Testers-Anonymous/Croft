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

  it('records a ban reported twice only once, and stores a redelivery once', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(event('ban'), T0);
    await mirror.add(event('ban'), at(2));
    const chat = event('chat.message');
    await mirror.add(chat, T0);
    await mirror.add(chat, T0);
    expect(await queued()).toHaveLength(2);
  });

  it('a late ban drops only what was written before it', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    const said = (text: string, when: Date) => ({
      ...event('chat.message', text),
      timestamp: when.toISOString(),
    });
    await mirror.add(said('before', T0), T0);
    await mirror.add(said('after', at(20)), at(20));
    await mirror.add({ ...event('ban'), timestamp: at(10).toISOString() }, at(40));
    const left = (await queued()).map((r) => r.line).join();
    expect(left).toContain('after');
    expect(left).not.toContain('before');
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

  const lines = async () => (await queued()).sort((a, b) => a.id - b.id).map((r) => r.line);
  const message = (i: number) => String((send.mock.calls[i]?.[1] as { message?: string })?.message);
  const chat = (id: string, text: string, userId = 'u1', name = 'viewer') =>
    ({
      ...event('chat.message'),
      source: { userId, username: name, displayName: 'Viewer' },
      // Twitch IRC (twitch/src/chat.ts) shape.
      data: { text, messageId: id },
    }) as StreamEvent;
  const twitchDelete = (messageId: string) =>
    ({
      ...event('message.delete'),
      source: { userId: '', username: 'viewer', displayName: 'viewer' },
      data: { messageId },
    }) as StreamEvent;
  const sendsIds = () => send.mockImplementation(async () => ({ ok: true, output: { id: 'd1' } }));

  it('does not send a message deleted or timed out while it waited', async () => {
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(chat('m1', 'deleted'), T0);
    await mirror.add(chat('m2', 'timed out', 'u2', 'other'), T0);
    await mirror.add(chat('m3', 'stays', 'u3', 'third'), T0);
    await mirror.add(twitchDelete('m1'), at(1));
    await mirror.add(
      {
        ...event('timeout'),
        source: { userId: 'u2', username: 'other', displayName: 'other' },
        data: { durationSeconds: 600 },
      } as StreamEvent,
      at(1),
    );
    await mirror.flush(at(2));
    expect(message(0)).not.toContain(': deleted');
    expect(message(0)).not.toContain(': timed out');
    expect(message(0)).toContain('stays');
    expect(message(0)).toContain('a message from **Viewer** was removed');
    expect(message(0)).toContain('was timed out for 600s');
  });

  it('edits an already mirrored message when it is deleted', async () => {
    sendsIds();
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(chat('m1', 'rude'), T0);
    await mirror.add(chat('m2', 'fine'), T0);
    await mirror.flush(at(1));
    await mirror.add(twitchDelete('m1'), at(2));
    await mirror.flush(at(3));
    expect(send.mock.calls[1]?.[1]).toEqual({
      channelId: '42',
      mirror: true,
      editMessageId: 'd1',
      message: '[Twitch] **Viewer:** [removed by a moderator]\n[Twitch] **Viewer:** fine',
    });
  });

  it('adds the moderator when the second report of a timeout knows who it was', async () => {
    sendsIds();
    const mirror = createMirror(testDb.db, () => discord);
    const source = { userId: 'u1', username: 'viewer', displayName: 'Viewer' };
    await mirror.add({ ...event('timeout'), source, data: { durationSeconds: 60 } }, T0);
    await mirror.flush(at(1));
    // EventSub shape (twitch/src/normalize.ts ban()).
    const eventSub = {
      ...event('timeout'),
      source,
      data: {
        moderatorUsername: 'ModName',
        bannedAt: T0.toISOString(),
        endsAt: at(60).toISOString(),
        isPermanent: false,
      },
    } as StreamEvent;
    await mirror.add(eventSub, at(2));
    await mirror.flush(at(3));
    expect(await queued()).toHaveLength(1);
    expect(message(1)).toBe('⏱️ [Twitch] **Viewer** was timed out for 60s by **ModName**');
  });

  it('says how much it skipped after a long outage, and only once it got through', async () => {
    send.mockResolvedValueOnce({ ok: false, error: 'down' });
    const mirror = createMirror(testDb.db, () => discord);
    const later = at(3 * 3600);
    await mirror.add(chat('m1', 'old'), later);
    await mirror.add(chat('m2', 'older'), later);
    await mirror.flush(later);
    await mirror.flush(at(3 * 3600 + 60));
    expect(message(1)).toBe('_2 older lines skipped_');
    expect(await queued()).toHaveLength(0);
  });

  it('gets past a batch Discord refuses by finding the line it will not take', async () => {
    send.mockImplementation(async (_type, payload: { message: string }) =>
      payload.message.includes('bad')
        ? { ok: false, error: '400', output: { refused: true } }
        : { ok: true, output: { id: 'd1' } },
    );
    const mirror = createMirror(testDb.db, () => discord);
    await mirror.add(chat('m1', 'one'), T0);
    await mirror.add(chat('m2', 'bad'), T0);
    await mirror.add(chat('m3', 'three'), T0);
    for (let i = 1; i <= 4; i++) await mirror.flush(at(i));
    expect(await lines()).toEqual(['[Twitch] **Viewer:** one', '[Twitch] **Viewer:** three']);
    expect((await queued()).every((r) => r.sentAt)).toBe(true);
  });
});
