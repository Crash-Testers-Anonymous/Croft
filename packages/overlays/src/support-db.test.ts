/** Against a real Postgres: set TEST_DATABASE_URL (CI does). It makes and drops its own database. */
import { createDb, type Database } from '@streamtool/db';
import { runMigrations } from '@streamtool/db/run-migrations';
import type { StreamEvent } from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordSupport } from './support-tracker.js';
import { moderate, pruneSupport } from './support-upkeep.js';
import { getSupporters } from './supporters.js';
import { addUnitsOnce } from './tip-cup.js';

const admin = process.env.TEST_DATABASE_URL;
const name = `croft_test_${process.pid}`;

const event = (
  type: string,
  platform: string,
  data: Record<string, unknown>,
  userId = 'UC1',
  at = new Date().toISOString(),
) =>
  ({
    id: crypto.randomUUID(), // new on every publish
    timestamp: at,
    type,
    platform,
    source: { userId, username: userId, displayName: userId },
    data,
  }) as StreamEvent;

describe.skipIf(!admin)('support ledger in Postgres', () => {
  let db: Database;
  const run = (query: string) => db.execute(sql.raw(query));
  const recent = async (kinds?: Parameters<typeof getSupporters>[2]) =>
    (await getSupporters(db, 'all-time', kinds)).recent.map((e) => e.kind);

  async function onAdmin(statement: string) {
    const { default: pg } = await import('pg');
    for (let tries = 0; ; tries++) {
      const client = new pg.Client(admin);
      try {
        await client.connect();
        await client.query(statement);
        return;
      } catch (err) {
        if (tries >= 60) throw err; // the CI sidecar may still be starting
        await new Promise((done) => setTimeout(done, 1000));
      } finally {
        await client.end().catch(() => {});
      }
    }
  }

  beforeAll(async () => {
    await onAdmin(`CREATE DATABASE ${name}`);
    const url = new URL(admin!);
    url.pathname = `/${name}`;
    db = createDb(url.href);
    await runMigrations(db);
  }, 90_000);

  afterAll(async () => {
    await db?.$client.end();
    await onAdmin(`DROP DATABASE ${name} WITH (FORCE)`);
  });

  const superchat = (messageId: string, currency = 'USD') =>
    event('superchat', 'youtube', { amountMicros: 5_000_000, currency, messageId });

  it('counts a superchat read again after a restart once, in ledger and tip cup', async () => {
    expect(await recordSupport(db, superchat('m1'))).not.toBeNull();
    expect(await recordSupport(db, superchat('m1'))).toBeNull();
    expect(await addUnitsOnce(db, 'youtube:m1', 'p', 5)).toBe(5);
    expect(await addUnitsOnce(db, 'youtube:m1', 'p', 5)).toBeNull();
  });

  it('removes a deleted message and hides a timed-out viewer only for the timeout', async () => {
    await run('DELETE FROM support_events');
    await recordSupport(db, superchat('m2'));
    await recordSupport(db, event('follow', 'twitch', { eventId: 'f1' }, 'tw1'));
    await moderate(db, event('message.delete', 'youtube', { deletedMessageId: 'm2' }), () => {});
    expect(await recent()).toEqual(['follow']);
    await moderate(db, event('timeout', 'twitch', { durationSeconds: 600 }, 'tw1'), () => {});
    expect(await recent()).toEqual([]);
    await run(`UPDATE support_events SET hidden_until = now() - interval '1 second'`);
    expect(await recent()).toEqual(['follow']);
  });

  it('an unban brings a viewer back, but not a deleted message', async () => {
    await run('DELETE FROM support_events');
    await recordSupport(db, event('follow', 'twitch', { eventId: 'b1' }, 'tw2'));
    await recordSupport(db, event('cheer', 'twitch', { bits: 5, messageId: 'b2' }, 'tw2'));
    await moderate(db, event('message.delete', 'twitch', { messageId: 'b2' }), () => {});
    await moderate(db, event('ban', 'twitch', {}, 'tw2'), () => {});
    expect(await recent()).toEqual([]);
    await moderate(db, event('unban', 'twitch', {}, 'tw2'), () => {});
    expect(await recent()).toEqual(['follow']);
  });

  it('keeps tips in the list however many follows come after', async () => {
    await run('DELETE FROM support_events');
    await recordSupport(db, superchat('m3'));
    for (let i = 0; i < 40; i++) {
      await recordSupport(db, event('follow', 'twitch', { eventId: `g${i}` }, `v${i}`));
    }
    expect(await recent(['superchat', 'tip'])).toEqual(['superchat']);
  });

  it('deletes old rows only when no list, total or goal needs them', async () => {
    await run('DELETE FROM support_events');
    await run('DELETE FROM goal_state');
    await run(`INSERT INTO support_events
      (event_id, platform, kind, user_id, username, display_name, occurred_at)
      SELECT k || n, 'twitch', k, 'u', 'u', 'u', now() - interval '90 days'
      FROM (VALUES ('follow'), ('sub'), ('tip')) kinds(k), generate_series(1, 150) n`);
    await run(`INSERT INTO goal_state (kind, after_id)
      SELECT 'sub', 0`);
    await pruneSupport(db);
    const { rows } = await run('SELECT kind, count(*)::int AS n FROM support_events GROUP BY kind');
    expect(Object.fromEntries(rows.map((r) => [r.kind, r.n]))).toEqual({
      follow: 100,
      sub: 150,
      tip: 150,
    });
  });

  it('seeds the new commands switched off', async () => {
    const { rows } = await run(
      `SELECT enabled FROM actions WHERE name IN ('!subathon', '!countdown')`,
    );
    expect(rows.map((r) => r.enabled)).toEqual([false, false]);
  });

  it('"this stream" starts at the running stream, not at one whose end was missed', async () => {
    await run('DELETE FROM support_events');
    await run('DELETE FROM stream_sessions');
    await run(`INSERT INTO stream_sessions (platform, started_at, last_seen_at) VALUES
      ('kick', now() - interval '3 days', now() - interval '2 days'),
      ('twitch', now() - interval '2 hours', now()),
      ('youtube', now() - interval '1 hour', now())`);
    const tip = (txnId: string, amount: number, name: string, hoursAgo: number) =>
      recordSupport(
        db,
        event(
          'donation',
          'kofi',
          { amount, currency: 'USD', txnId },
          name,
          new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
        ),
      );
    await tip('old', 500, 'Earlier', 60);
    await tip('new', 5, 'Now', 1.5); // after Twitch went live, before YouTube did
    expect((await getSupporters(db, 'stream')).top.tipper?.name).toBe('Now');
    // Every end was missed: still the last stream, not the oldest.
    await run(`UPDATE stream_sessions SET last_seen_at = now() - interval '1 day'
      WHERE platform <> 'youtube'`);
    await run(`DELETE FROM stream_sessions WHERE platform = 'youtube'`);
    expect((await getSupporters(db, 'stream')).top.tipper?.name).toBe('Now');
  });
});
