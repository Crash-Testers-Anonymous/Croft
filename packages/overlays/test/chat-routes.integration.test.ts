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
import express, { type RequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { registerChatRoutes } from '../src/chat-routes.js';

describe('chat overlay routes', () => {
  let testDb: TestDatabase;
  let server: Server;
  let base: string;
  const lookup = vi.fn(async (_login: string) => 'They/Them' as string | null);
  const requireToken: RequestHandler = (req, res, next) => {
    if (req.query.token === 't') next();
    else res.status(401).json({ error: 'unauthorized' });
  };

  beforeAll(async () => {
    testDb = await startTestDatabase();
    const app = express();
    registerChatRoutes(app, testDb.db, requireToken, lookup);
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
        colour: '#38bdf8',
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
});
