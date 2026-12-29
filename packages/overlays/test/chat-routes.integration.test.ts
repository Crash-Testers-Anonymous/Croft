/** What a chat-fed overlay loads when it (re)connects, on a real Postgres. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  chatBadgeGrants,
  chatBadges,
  highlightState,
  overlaySettings,
  pixelCanvas,
} from '@streamtool/db';
import { toyObsKey } from '@streamtool/shared';
import express, { type RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { registerChatRoutes } from '../src/chat-routes.js';

describe('chat overlay routes', () => {
  let testDb: TestDatabase;
  let server: Server;
  let base: string;
  const lookup = vi.fn(async (_login: string) => 'They/Them' as string | null);
  const pending = new Map<string, string>();
  const published: string[] = [];
  const redis = {
    getdel: async (key: string) => {
      const value = pending.get(key) ?? null;
      pending.delete(key);
      return value;
    },
    publish: async (_channel: string, message: string) => published.push(message),
  } as unknown as Redis;
  const requireToken: RequestHandler = (req, res, next) => {
    if (req.query.token === 't') next();
    else res.status(401).json({ error: 'unauthorized' });
  };

  beforeAll(async () => {
    testDb = await startTestDatabase();
    const app = express();
    app.use(express.json());
    registerChatRoutes(app, testDb.db, requireToken, lookup, redis);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 90_000);
  afterAll(async () => {
    server.close();
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    lookup.mockClear();
  });

  const get = async (path: string) => {
    const res = await fetch(`${base}${path}`);
    // biome-ignore lint/suspicious/noExplicitAny: the test reads loosely typed JSON
    return { status: res.status, body: (await res.json()) as any };
  };

  it('keeps viewer text and names behind the token', async () => {
    for (const path of [
      '/overlays/highlight/snapshot',
      '/overlays/chat/badges',
      '/overlays/pixel-canvas/snapshot',
      '/overlays/pronouns/viewer',
    ]) {
      expect((await get(path)).status).toBe(401);
    }
  });

  it('gives the highlight being shown', async () => {
    expect((await get('/overlays/highlight/snapshot?token=t')).body.highlight).toBeNull();
    await testDb.db.insert(highlightState).values({
      id: 1,
      kind: 'message',
      platform: 'twitch',
      messageId: 'm1',
      userId: 'u1',
      displayName: 'Viewer',
      content: 'hello',
    });
    expect((await get('/overlays/highlight/snapshot?token=t')).body.highlight).toEqual({
      kind: 'message',
      platform: 'twitch',
      messageId: 'm1',
      userId: 'u1',
      name: 'Viewer',
      text: 'hello',
    });
  });

  it('gives who holds which badge', async () => {
    const [badge] = await testDb.db.insert(chatBadges).values({ name: 'Regular' }).returning();
    await testDb.db
      .insert(chatBadgeGrants)
      .values({ badgeId: badge.id, platform: 'twitch', username: 'viewer' });
    expect((await get('/overlays/chat/badges?token=t')).body.grants).toEqual([
      {
        platform: 'twitch',
        username: 'viewer',
        name: 'Regular',
        symbol: 'star',
        colour: '#ff4fa3',
        image: null,
      },
    ]);
  });

  it('gives the canvas, cut to its current size', async () => {
    const pixel = { colour: '#ffffff', platform: 'twitch', userId: 'u1' };
    await testDb.db.insert(pixelCanvas).values([
      { ...pixel, x: 1, y: 1 },
      { ...pixel, x: 40, y: 1 },
    ]);
    const { body } = await get('/overlays/pixel-canvas/snapshot?token=t');
    expect(body).toEqual({ width: 32, height: 18, pixels: [{ x: 1, y: 1, colour: '#ffffff' }] });
  });

  it('asks for pronouns only when a chat box has them switched on', async () => {
    expect((await get('/overlays/pronouns/viewer?token=t')).body.pronouns).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect((await get('/overlays/pronouns/viewer?token=t&pronouns=1')).body.pronouns).toBe(
      'They/Them',
    );
    await testDb.db
      .insert(overlaySettings)
      .values({ overlay: 'chat-box-horizontal', settings: { pronouns: true } });
    expect((await get('/overlays/pronouns/viewer?token=t')).body.pronouns).toBe('They/Them');
  });

  it("starts a toy's OBS part once, when an overlay says the toy is on screen", async () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    const payload = { action: 'ToyBarrelRoll', sceneName: 'Live', sourceName: 'Cam' };
    pending.set(toyObsKey(id), JSON.stringify(payload));
    const started = (token: string, body: unknown) =>
      fetch(`${base}/overlays/screen-toys/started?token=${token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await started('wrong', { id })).status).toBe(401);
    expect(published).toEqual([]);
    // Two sources showing the overlay: OBS is asked once.
    await started('t', { id });
    await started('t', { id });
    await started('t', { id: '../x' });
    expect(published.map((m) => JSON.parse(m))).toMatchObject([
      { target: 'integrations', type: 'obs.command', payload },
    ]);
  });
});
