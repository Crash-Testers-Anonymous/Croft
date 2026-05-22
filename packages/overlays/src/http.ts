import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { type Database, overlays as overlaysTable } from '@streamtool/db';
import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import express, { type Express } from 'express';
import { BUILTIN_OVERLAYS_DIR, PUBLIC_DIR } from './config.js';
import { getUserOverlay, listUserOverlays } from './discovery.js';
import { BUILTIN_EVENT_TYPES, BUILTIN_OVERLAY_NAMES } from './registry.js';
import {
  currentPeriodKey,
  getTipCupConfig,
  getTotal,
  resetTotal,
  updateTipCupConfig,
} from './tip-cup.js';
import { pushToOverlay } from './ws-server.js';

const NAME_RE = /^[a-zA-Z0-9_-]+$/;

function isSafeName(name: string): boolean {
  return NAME_RE.test(name) && normalize(name) === name;
}

async function injectStreamtool(html: string, overlayName: string): Promise<string> {
  if (html.includes('/streamtool.js')) return html; // author already wired it in themselves
  const bootstrap =
    `<script>window.__STREAMTOOL_OVERLAY__=${JSON.stringify(overlayName)};</script>` +
    `<script src="/streamtool.js"></script>`;
  if (html.includes('</head>')) return html.replace('</head>', `${bootstrap}</head>`);
  if (html.includes('<body')) return html.replace(/<body[^>]*>/, (tag) => `${tag}${bootstrap}`);
  return `${bootstrap}${html}`;
}

export function createHttpApp(db: Database): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) =>
    res.json({ service: 'overlays', status: 'ok', eventsChannel: STREAM_EVENTS_CHANNEL }),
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

  app.post('/overlays/:name/test', async (req, res) => {
    const { name } = req.params;
    if (!isSafeName(name)) return res.status(400).json({ error: 'invalid overlay name' });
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

  app.post('/overlays/tip-cup/config', async (req, res) => {
    const updated = await updateTipCupConfig(db, req.body ?? {});
    res.json(updated);
  });

  app.get('/overlays/tip-cup/total', async (_req, res) => {
    const config = await getTipCupConfig(db);
    const periodKey = currentPeriodKey(config.resetPeriod);
    const total = await getTotal(db, periodKey);
    res.json({ total, goal: config.goalUnits, unitLabel: config.unitLabel, periodKey });
  });

  app.post('/overlays/tip-cup/reset', async (_req, res) => {
    const config = await getTipCupConfig(db);
    const periodKey = currentPeriodKey(config.resetPeriod);
    await resetTotal(db, periodKey);
    pushToOverlay('tip-cup', 'tip-cup.update', {
      total: 0,
      goal: config.goalUnits,
      unitLabel: config.unitLabel,
    });
    res.json({ ok: true });
  });

  // --- User overlays: /overlays/user/<name>[/<asset>] ---

  app.get('/overlays/user/:name', async (req, res, next) => {
    const { name } = req.params;
    if (!isSafeName(name)) return res.status(400).send('invalid overlay name');
    const def = getUserOverlay(name);
    if (!def) return next();
    const filePath = def.dir.endsWith('.html') ? def.dir : join(def.dir, 'index.html');
    // registering the overlay in the DB is discovery's job; 404 here just means "not found yet"
    await db
      .insert(overlaysTable)
      .values({ name, type: 'user', filePath: def.dir })
      .onConflictDoNothing({ target: overlaysTable.name })
      .catch(() => {});
    try {
      const html = await readFile(filePath, 'utf8');
      res.type('html').send(await injectStreamtool(html, name));
    } catch {
      res.status(404).send('overlay not found');
    }
  });

  app.get('/overlays/user/:name/:asset', (req, res, next) => {
    const { name, asset } = req.params;
    if (!isSafeName(name) || !isSafeName(asset.replace(/\.[a-z0-9]+$/i, ''))) return next();
    const def = getUserOverlay(name);
    if (!def || def.dir.endsWith('.html')) return next();
    res.sendFile(join(def.dir, asset), (err) => {
      if (err) next();
    });
  });

  // --- Built-in overlays: /overlays/<name>[/<asset>] ---

  app.get('/overlays/:name', async (req, res, next) => {
    const { name } = req.params;
    if (!isSafeName(name) || !BUILTIN_OVERLAY_NAMES.includes(name)) return next();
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
    if (!isSafeName(name) || !BUILTIN_OVERLAY_NAMES.includes(name)) return next();
    if (!/^[a-zA-Z0-9_.-]+$/.test(asset) || asset.includes('..')) return next();
    res.sendFile(join(BUILTIN_OVERLAYS_DIR, name, asset), (err) => {
      if (err) next();
    });
  });

  return app;
}
