import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Database, pingDb } from '@streamtool/db';
import { createReadinessHandler, STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import { BUILTIN_OVERLAYS_DIR, OVERLAYS_TOKEN, PUBLIC_DIR } from './config.js';
import { getUserOverlay, listUserOverlays } from './discovery.js';
import { BUILTIN_EVENT_TYPES, BUILTIN_OVERLAY_NAMES, isSafeOverlayName } from './registry.js';
import {
  currentPeriodKey,
  getTipCupConfig,
  getTotal,
  resetTotal,
  updateTipCupConfig,
} from './tip-cup.js';
import { pushToOverlay } from './ws-server.js';

async function injectStreamtool(html: string, overlayName: string): Promise<string> {
  if (html.includes('/streamtool.js')) return html; // author already wired it in themselves
  const bootstrap =
    `<script>window.__STREAMTOOL_OVERLAY__=${JSON.stringify(overlayName)};</script>` +
    `<script src="/streamtool.js"></script>`;
  if (html.includes('</head>')) return html.replace('</head>', `${bootstrap}</head>`);
  if (html.includes('<body')) return html.replace(/<body[^>]*>/, (tag) => `${tag}${bootstrap}`);
  return `${bootstrap}${html}`;
}

/** Gates every endpoint that mutates on-stream state (fake alerts, donation total). Same
 * "unset = no auth, fine for local dev" convention as core's CORE_WS_TOKEN and the overlay
 * WS's OVERLAYS_TOKEN check in ws-server.ts — but should always be set outside dev. */
function requireToken(req: Request, res: Response, next: NextFunction): void {
  if (!OVERLAYS_TOKEN) {
    next();
    return;
  }
  const provided = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? req.query.token;
  if (provided === OVERLAYS_TOKEN) {
    next();
    return;
  }
  res.status(401).json({ error: 'unauthorized' });
}

export function createHttpApp(db: Database, redisSubscriber: Redis): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) =>
    res.json({ service: 'overlays', status: 'ok', eventsChannel: STREAM_EVENTS_CHANNEL }),
  );

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable, so k8s stops routing
  // overlay page loads / tip-cup or fake-alert requests to a replica that can't actually receive
  // events. See packages/shared/src/readiness.ts.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => redisSubscriber.ping() },
    ]),
  );

  app.get('/streamtool.js', (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'streamtool.js'));
  });

  // --- Dashboard integration ---

  app.get('/overlays', async (_req, res) => {
    const builtins = BUILTIN_OVERLAY_NAMES.map((name) => ({
      name,
      type: 'builtin' as const,
      url: `/overlays/${name}`,
      eventTypes: BUILTIN_EVENT_TYPES[name],
    }));
    const users = listUserOverlays().map((def) => ({
      name: def.name,
      type: 'user' as const,
      url: `/overlays/user/${def.name}`,
      eventTypes: '*' as const,
    }));
    res.json([...builtins, ...users]);
  });

  app.post('/overlays/:name/test', requireToken, async (req, res) => {
    const { name } = req.params;
    if (!isSafeOverlayName(name)) return res.status(400).json({ error: 'invalid overlay name' });
    const type = (req.body?.type as string | undefined) ?? 'test.event';
    const data = (req.body?.data as Record<string, unknown> | undefined) ?? {
      message: 'Test alert!',
    };
    const sent = pushToOverlay(name, type, data);
    res.json({ ok: true, delivered: sent });
  });

  // --- Tip-cup / support-meter ---

  app.get('/overlays/tip-cup/config', async (_req, res) => {
    res.json(await getTipCupConfig(db));
  });

  app.post('/overlays/tip-cup/config', requireToken, async (req, res) => {
    const updated = await updateTipCupConfig(db, req.body ?? {});
    res.json(updated);
  });

  app.get('/overlays/tip-cup/total', async (_req, res) => {
    const config = await getTipCupConfig(db);
    const periodKey = currentPeriodKey(config.resetPeriod, config.timezone);
    const total = await getTotal(db, periodKey);
    res.json({ total, goal: config.goalUnits, unitLabel: config.unitLabel, periodKey });
  });

  app.post('/overlays/tip-cup/reset', requireToken, async (_req, res) => {
    const config = await getTipCupConfig(db);
    const periodKey = currentPeriodKey(config.resetPeriod, config.timezone);
    await resetTotal(db, periodKey);
    pushToOverlay('tip-cup', 'tip-cup.update', {
      total: 0,
      goal: config.goalUnits,
      unitLabel: config.unitLabel,
    });
    res.json({ ok: true });
  });

  // --- User overlays: /overlays/user/<name>[/<asset>] ---
  // Discovery (discovery.ts) owns every write to the `overlays` table's user rows —
  // this route only ever reads the in-memory registry it maintains.

  app.get('/overlays/user/:name', async (req, res, next) => {
    const { name } = req.params;
    if (!isSafeOverlayName(name)) return res.status(400).send('invalid overlay name');
    const def = getUserOverlay(name);
    if (!def) return next();
    try {
      const html = await readFile(def.entry, 'utf8');
      res.type('html').send(await injectStreamtool(html, name));
    } catch {
      res.status(404).send('overlay not found');
    }
  });

  app.get('/overlays/user/:name/:asset', (req, res, next) => {
    const { name, asset } = req.params;
    if (!isSafeOverlayName(name) || !isSafeOverlayName(asset.replace(/\.[a-z0-9]+$/i, ''))) {
      return next();
    }
    const def = getUserOverlay(name);
    if (!def?.hasAssets) return next();
    res.sendFile(join(def.dir, asset), (err) => {
      if (err) next();
    });
  });

  // --- Built-in overlays: /overlays/<name>[/<asset>] ---

  app.get('/overlays/:name', async (req, res, next) => {
    const { name } = req.params;
    if (!isSafeOverlayName(name) || !BUILTIN_OVERLAY_NAMES.includes(name)) return next();
    const filePath = join(BUILTIN_OVERLAYS_DIR, name, 'index.html');
    try {
      const html = await readFile(filePath, 'utf8');
      res.type('html').send(await injectStreamtool(html, name));
    } catch {
      res.status(404).send('overlay not found');
    }
  });

  app.get('/overlays/:name/:asset', (req, res, next) => {
    const { name, asset } = req.params;
    if (!isSafeOverlayName(name) || !BUILTIN_OVERLAY_NAMES.includes(name)) return next();
    if (!/^[a-zA-Z0-9_.-]+$/.test(asset) || asset.includes('..')) return next();
    res.sendFile(join(BUILTIN_OVERLAYS_DIR, name, asset), (err) => {
      if (err) next();
    });
  });

  return app;
}
