import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream';
import { type Database, pingDb } from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  POKEBALLS,
  STREAM_EVENTS_STREAM,
  securityHeaders,
  themeCss,
} from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import multer, { MulterError } from 'multer';
import { getAdBreakSnapshot } from './ad-break.js';
import { registerAlertRoutes } from './alert-routes.js';
import { twitchAvatarUrl } from './avatar-lookup.js';
import { getBingoBoardSnapshot } from './bingo.js';
import { registerChatRoutes } from './chat-routes.js';
import {
  ALLOWED_CLIP_EXTENSIONS,
  CLIPS_DIR,
  clipUploadFilename,
  createClipUpload,
  deleteClipUpload,
  isValidOrientation,
  listClipUploads,
} from './clips.js';
import { getClipPool } from './clips-snapshot.js';
import {
  BUILTIN_OVERLAYS_DIR,
  OVERLAYS_TOKEN,
  PRONOUNS_API_URL,
  PUBLIC_DIR,
  USER_OVERLAYS_DIR,
} from './config.js';
import { getCounterSnapshot } from './counters.js';
import { getCreditsSnapshot, updateCreditsConfig } from './credits.js';
import { getUserOverlay, listUserOverlays } from './discovery.js';
import { getGameEffectsSnapshot } from './game-effects.js';
import { registerGameOverlayRoutes } from './games.js';
import { createNowPlaying, type NowPlaying } from './now-playing.js';
import { registerNowPlayingRoutes } from './now-playing-routes.js';
import { outsideNeedsToken } from './outside.js';
import {
  clearParty,
  deleteSet,
  getBallSprite,
  getParty,
  getSprite,
  listSets,
  listSpecies,
  loadSet,
  PARTY_SIZE,
  SET_NAME_MAX,
  saveSet,
  setPartySlot,
  UnknownPokemonError,
} from './pokeball.js';
import { createPronounLookup } from './pronouns.js';
import { getQueueSnapshot } from './queue.js';
import { getPollSnapshot, getRaffleSnapshot } from './raffles.js';
import {
  BUILTIN_EVENT_TYPES,
  BUILTIN_OVERLAY_NAMES,
  DEFAULT_TEST_EVENTS,
  isBuiltinOverlayName,
  isSafeOverlayName,
} from './registry.js';
import { getAvatarSnapshot, getCatchSnapshot, getDropSnapshot } from './screen-games.js';
import { registerSettingsRoutes } from './settings-routes.js';
import { currentShoutout, enqueueShoutout, finishShoutout, tickShoutouts } from './shoutout.js';
import { addFriend, findPeople, listFriends, removeFriend } from './shoutout-friends.js';
import { registerStreamInfoRoutes } from './stream-info-routes.js';
import { currentTheme } from './theme.js';
import {
  aggregateFinancialEvents,
  currentPeriodKey,
  getTipCupConfig,
  getTotal,
  resetTotal,
  updateTipCupConfig,
} from './tip-cup.js';
import { ackPlayed, fetchCurrentItem, fetchMedia } from './tts-player.js';
import { getLurkerSnapshot, getPodiumSnapshot } from './viewers.js';
import { connectedOverlayNames, pushToOverlay } from './ws-server.js';

const log = createLogger('overlays');

async function injectStreamtool(html: string, overlayName: string): Promise<string> {
  let bootstrap =
    `<style>${themeCss(currentTheme())}</style>` +
    `<script>window.__CROFT_THEME__=${JSON.stringify(currentTheme())};</script>`;
  // unless the author already wired it in themselves
  if (!html.includes('/streamtool.js')) {
    bootstrap +=
      `<script>window.__STREAMTOOL_OVERLAY__=${JSON.stringify(overlayName)};</script>` +
      `<script src="/streamtool.js"></script>`;
  }
  // First, so that the page's own scripts and styles find it.
  if (/<head[^>]*>/.test(html)) return html.replace(/<head[^>]*>/, (tag) => `${tag}${bootstrap}`);
  if (html.includes('<body')) return html.replace(/<body[^>]*>/, (tag) => `${tag}${bootstrap}`);
  return `${bootstrap}${html}`;
}

/** Boot-time guard, mirroring packages/shared/src/http-auth.ts's requireServiceToken: an unset
 * token used to mean "every overlay write route is open" unconditionally (C9 in the engineering
 * review) — the exact inverse of every other service's fail-closed SERVICE_TOKEN/CORE_WS_TOKEN
 * check. That mattered because these routes write files that discovery.ts's fs.watch picks up
 * and serves back *executable* into the streamer's OBS browser source: an unauthenticated
 * `POST /overlays/user/:name` with a <script> payload was a live, unauthenticated stored-XSS
 * path. Call once at startup so production refuses to boot open, same as every other service. */
function assertOverlaysTokenConfigured(): void {
  if (OVERLAYS_TOKEN) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[overlays] OVERLAYS_TOKEN is not set. Refusing to start with unauthenticated overlay ' +
        'write routes in production — generate one with `openssl rand -base64 32` and set ' +
        'OVERLAYS_TOKEN in .env.',
    );
  }
  log.warn(
    'OVERLAYS_TOKEN is not set — overlay write routes are UNAUTHENTICATED. Only acceptable for local development.',
  );
}

/** Gates every endpoint that mutates on-stream state (fake alerts, donation total, and the
 * overlay/upload write routes) or writes files served back into the streamer's OBS browser
 * source. Unset-token behavior is decided once, at startup, by assertOverlaysTokenConfigured —
 * by the time this middleware runs, an unset token in production has already refused to boot; an
 * unset token outside production is a deliberately logged local-dev convenience, same as core's
 * SERVICE_TOKEN and the overlay WS's OVERLAYS_TOKEN check in ws-server.ts. */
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

class InvalidOverlayNameError extends Error {}
class UnsupportedOverlayFileError extends Error {}

// Broad but bounded — everything a hand-built overlay reasonably needs (markup, styling, script,
// images, fonts, audio for cue sounds) without accepting arbitrary file types onto disk.
const ALLOWED_OVERLAY_EXTENSIONS = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.webp',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.woff',
  '.woff2',
  '.ttf',
]);

/** Both the "create from pasted HTML" and "upload files" routes write into
 * USER_OVERLAYS_DIR/<name>/ — validated once here so neither route can be used to escape that
 * directory or shadow a built-in overlay name. */
function assertValidUserOverlayName(name: string): void {
  if (!isSafeOverlayName(name)) {
    throw new InvalidOverlayNameError(
      'Overlay name may only contain letters, numbers, "_", and "-".',
    );
  }
  if (isBuiltinOverlayName(name)) {
    throw new InvalidOverlayNameError(`"${name}" is a built-in overlay name — pick another.`);
  }
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const { name } = req.params;
      try {
        assertValidUserOverlayName(name);
      } catch (err) {
        cb(err as Error, '');
        return;
      }
      const dir = join(USER_OVERLAYS_DIR, name);
      mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    // Uploaded files keep their own name (not randomized like tts's SFX library) — an overlay's
    // index.html references its sibling assets by literal filename (<script src="app.js">), so
    // renaming would break every relative reference the author wrote.
    filename: (_req, file, cb) => cb(null, file.originalname),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 30 },
  fileFilter: (_req, file, cb) => {
    if (!isSafeOverlayName(file.originalname.replace(/\.[a-z0-9]+$/i, ''))) {
      cb(new UnsupportedOverlayFileError(`invalid file name "${file.originalname}"`));
      return;
    }
    const ext = extname(file.originalname).toLowerCase();
    if (!ALLOWED_OVERLAY_EXTENSIONS.has(ext)) {
      cb(new UnsupportedOverlayFileError(`unsupported file type "${ext || '(none)'}"`));
      return;
    }
    cb(null, true);
  },
});

class UnsupportedClipFileError extends Error {}

// Clips run considerably larger than a typical overlay asset (a 30-90s video clip vs. a PNG/JS
// file), so this gets a much higher size ceiling than `upload` above — 200MB comfortably covers a
// couple minutes of 1080p footage without inviting an accidental multi-GB upload.
const uploadClip = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, CLIPS_DIR),
    filename: (_req, file, cb) => cb(null, clipUploadFilename(file.originalname)),
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = extname(file.originalname).toLowerCase();
    if (!ALLOWED_CLIP_EXTENSIONS.has(ext)) {
      cb(
        new UnsupportedClipFileError(
          `unsupported file type "${ext || '(none)'}" — allowed: mp4, webm, mov`,
        ),
      );
      return;
    }
    cb(null, true);
  },
});

export function createHttpApp(
  db: Database,
  healthRedis: Redis,
  nowPlaying: NowPlaying = createNowPlaying(db, () => undefined),
): Express {
  assertOverlaysTokenConfigured();

  const app = express();
  // No Content-Security-Policy here, unlike every other service — overlays exists specifically to
  // serve streamer-authored HTML/JS (custom overlays, inline bootstrap scripts, third-party emote
  // embeds) as its whole purpose, and a wrong, overly-strict CSP wouldn't harden anything, it
  // would silently break legitimate overlays with no clear error for the streamer to debug. Still
  // gets X-Content-Type-Options/X-Frame-Options/Referrer-Policy and X-Powered-By removed — see
  // securityHeaders' own doc comment in @streamtool/shared for the full reasoning per service.
  app.use(securityHeaders());
  app.use(outsideNeedsToken);
  app.use(express.json());

  app.get('/health', (_req, res) =>
    res.json({ service: 'overlays', status: 'ok', eventsStream: STREAM_EVENTS_STREAM }),
  );

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable, so k8s stops routing
  // overlay page loads / tip-cup or fake-alert requests to a replica that can't actually receive
  // events. See packages/shared/src/readiness.ts.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => healthRedis.ping() },
    ]),
  );

  app.get('/streamtool.js', (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'streamtool.js'));
  });

  // Shared 7TV/BTTV/FFZ emote-rendering helper (D8) — same "explicit route, not a generic
  // PUBLIC_DIR static passthrough" convention as streamtool.js above. Both chat-box and
  // chat-box-horizontal include this via <script src="/emotes.js">.
  app.get('/emotes.js', (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'emotes.js'));
  });

  // Shared by both chat boxes: themes, own badges, pronouns and removal of moderated messages.
  for (const file of ['chat-extras.js', 'chat-extras.css']) {
    app.get(`/${file}`, (_req, res) => {
      res.sendFile(join(PUBLIC_DIR, file));
    });
  }

  // Before the built-in overlays' /overlays/:name/:asset route below.
  const lookupPronouns = createPronounLookup({ baseUrl: PRONOUNS_API_URL });
  // healthRedis is the service's one plain connection (the others block or subscribe).
  registerChatRoutes(app, db, requireToken, lookupPronouns, healthRedis);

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
    const fallback = DEFAULT_TEST_EVENTS[name] ?? {
      type: 'test.event',
      data: { message: 'Test alert!' },
    };
    const type = (req.body?.type as string | undefined) ?? fallback.type;
    const data = (req.body?.data as Record<string, unknown> | undefined) ?? fallback.data;
    const sent = pushToOverlay(name, type, data);
    res.json({ ok: true, delivered: sent });
  });

  // --- Counter overlay (initial snapshot only — live updates arrive via counter.update pushes) ---

  app.get('/overlays/counter/value', async (req, res) => {
    const id = Number(req.query.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'id query param must be an integer counter id' });
      return;
    }
    const snapshot = await getCounterSnapshot(db, id);
    if (!snapshot) {
      res.status(404).json({ error: 'Counter not found.' });
      return;
    }
    res.json(snapshot);
  });

  // --- Bingo overlay (initial snapshot only — live updates arrive via bingo.mark/bingo.win pushes) ---

  app.get('/overlays/bingo/board', async (_req, res) => {
    const snapshot = await getBingoBoardSnapshot(db);
    if (!snapshot) {
      res.status(404).json({ error: 'No active bingo board.' });
      return;
    }
    res.json(snapshot);
  });

  // --- Ad break overlay (snapshot on connect; live updates are ad.* events) ---

  app.get('/overlays/ad-break/state', async (_req, res) => {
    // null rather than 404: "no ad running" is the normal answer
    res.json({ ad: await getAdBreakSnapshot(db) });
  });

  // --- Raffle + poll overlays (initial snapshots only — live updates arrive via overlay.trigger pushes) ---

  app.get('/overlays/raffle/state', async (_req, res) => {
    const snapshot = await getRaffleSnapshot(db);
    if (!snapshot) {
      res.status(404).json({ error: 'No open raffle.' });
      return;
    }
    res.json(snapshot);
  });

  app.get('/overlays/poll/state', async (_req, res) => {
    const snapshot = await getPollSnapshot(db);
    if (!snapshot) {
      res.status(404).json({ error: 'No open poll.' });
      return;
    }
    res.json(snapshot);
  });

  app.get('/overlays/queue/state', async (_req, res) => {
    res.json(await getQueueSnapshot(db));
  });

  app.get(
    '/overlays/game-effects/state',
    asyncHandler(async (_req, res) => {
      res.json(await getGameEffectsSnapshot(healthRedis));
    }),
  );

  // --- Points games (see games.ts) ---

  app.get('/games.js', (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'games.js'));
  });
  app.get('/games.css', (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'games.css'));
  });
  registerGameOverlayRoutes(app, db);

  // --- Viewer features (see viewers.ts) ---

  app.get(
    '/overlays/lurkers/state',
    asyncHandler(async (_req, res) => {
      res.json(await getLurkerSnapshot(db));
    }),
  );

  app.get(
    '/overlays/viewer-podium/state',
    asyncHandler(async (req, res) => {
      res.json(
        await getPodiumSnapshot(db, {
          month: req.query.month === 'previous' ? 'previous' : 'current',
          basis: req.query.basis === 'hours' ? 'hours' : 'points',
        }),
      );
    }),
  );

  registerStreamInfoRoutes(app, db, requireToken);

  // --- Pokeball (see pokeball.ts) ---

  app.get(
    '/overlays/pokeball/state',
    asyncHandler(async (_req, res) => {
      res.json({ party: await getParty(db) });
    }),
  );

  app.post(
    '/overlays/pokeball/active',
    requireToken,
    asyncHandler(async (req, res) => {
      const { slot, pokemonId, ball } = req.body ?? {};
      if (!(Number.isInteger(slot) && slot >= 1 && slot <= PARTY_SIZE)) {
        return res.status(400).json({ error: `slot must be 1 to ${PARTY_SIZE}` });
      }
      if (pokemonId === undefined && ball === undefined) {
        return res.status(400).json({ error: 'pokemonId or ball is required' });
      }
      if (pokemonId != null && !(Number.isInteger(pokemonId) && pokemonId > 0)) {
        return res.status(400).json({ error: 'pokemonId must be a positive integer or null' });
      }
      if (ball !== undefined && !POKEBALLS.some((b) => b.id === ball)) {
        return res.status(400).json({ error: 'unknown ball' });
      }
      try {
        const party = await setPartySlot(db, slot, { pokemonId, ball });
        pushToOverlay('pokeball', 'pokeball.party', { party });
        res.json({ party });
      } catch (err) {
        if (err instanceof UnknownPokemonError) {
          return res.status(404).json({ error: err.message });
        }
        throw err;
      }
    }),
  );

  app.post(
    '/overlays/pokeball/clear',
    requireToken,
    asyncHandler(async (_req, res) => {
      const party = await clearParty(db);
      pushToOverlay('pokeball', 'pokeball.party', { party });
      res.json({ party });
    }),
  );

  app.get(
    '/overlays/pokeball/sets',
    requireToken,
    asyncHandler(async (_req, res) => {
      res.json(await listSets(db));
    }),
  );

  app.post(
    '/overlays/pokeball/sets',
    requireToken,
    asyncHandler(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > SET_NAME_MAX) {
        return res.status(400).json({ error: `name must be 1 to ${SET_NAME_MAX} characters` });
      }
      res.json(await saveSet(db, name));
    }),
  );

  app.post(
    '/overlays/pokeball/sets/:id/load',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const party = Number.isInteger(id) ? await loadSet(db, id) : null;
      if (!party) return res.status(404).json({ error: 'not found' });
      pushToOverlay('pokeball', 'pokeball.party', { party });
      res.json({ party });
    }),
  );

  app.delete(
    '/overlays/pokeball/sets/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!(Number.isInteger(id) && (await deleteSet(db, id)))) {
        return res.status(404).json({ error: 'not found' });
      }
      res.status(204).end();
    }),
  );

  app.get(
    '/overlays/pokeball/species',
    asyncHandler(async (_req, res) => {
      res.json(await listSpecies());
    }),
  );

  app.get(
    '/overlays/pokeball/sprite/:id',
    asyncHandler(async (req, res) => {
      const sprite = await getSprite(Number(req.params.id));
      if (!sprite) return res.status(404).json({ error: 'not found' });
      res.set('cache-control', 'public, max-age=86400').type('png').send(sprite);
    }),
  );

  app.get(
    '/overlays/pokeball/ball/:id',
    asyncHandler(async (req, res) => {
      const picture = await getBallSprite(String(req.params.id));
      if (!picture) return res.status(404).json({ error: 'not found' });
      res.set('cache-control', 'public, max-age=86400').type('png').send(picture);
    }),
  );

  // --- Screen games (see screen-games.ts) ---

  app.get(
    '/overlays/catch/state',
    asyncHandler(async (_req, res) => {
      res.json(await getCatchSnapshot(db));
    }),
  );

  app.get(
    '/overlays/drop/state',
    asyncHandler(async (_req, res) => {
      res.json(await getDropSnapshot(db));
    }),
  );

  app.get(
    '/overlays/avatars/state',
    asyncHandler(async (_req, res) => {
      res.json(await getAvatarSnapshot(db));
    }),
  );

  app.get(
    '/overlays/avatar/twitch/:id',
    asyncHandler(async (req, res) => {
      const url = await twitchAvatarUrl(req.params.id);
      if (!url) return res.status(404).end();
      res.redirect(302, url);
    }),
  );

  // --- TTS player (see tts-player.ts) ---

  app.get(
    '/overlays/tts-player/current',
    requireToken,
    asyncHandler(async (_req, res) => {
      res.json({ current: await fetchCurrentItem() });
    }),
  );

  app.post(
    '/overlays/tts-player/ack',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = req.body?.id;
      if (typeof id !== 'string') return res.status(400).json({ error: 'id is required' });
      res.json({ advanced: await ackPlayed(id) });
    }),
  );

  app.get(
    '/overlays/tts-player/media/:kind/:filename',
    requireToken,
    asyncHandler(async (req, res) => {
      const media = await fetchMedia(req.params.kind, req.params.filename, req.get('range'));
      if (!media) return res.status(404).json({ error: 'not found' });
      res.status(media.status).set(media.headers);
      if (!media.body) return res.end();
      // The file can vanish mid-stream (skip deletes it) and the player can navigate away.
      pipeline(media.body, res, () => {});
    }),
  );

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

  // Powers the dashboard Overview page's month-navigable monetization stat cards — see
  // aggregateFinancialEvents's own comment for why this is separate from /total above, and for
  // what the optional types/platforms filters are for.
  app.get('/overlays/tip-cup/aggregate', async (req, res) => {
    const from = req.query.from ? new Date(String(req.query.from)) : null;
    const to = req.query.to ? new Date(String(req.query.to)) : null;
    if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      res.status(400).json({ error: '"from" and "to" query params (ISO dates) are required.' });
      return;
    }
    const types = req.query.types ? String(req.query.types).split(',').filter(Boolean) : undefined;
    const platforms = req.query.platforms
      ? String(req.query.platforms).split(',').filter(Boolean)
      : undefined;
    res.json(await aggregateFinancialEvents(db, from, to, { types, platforms }));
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

  // --- Shoutout card (see shoutout.ts) ---

  app.get(
    '/overlays/shoutout/current',
    asyncHandler(async (_req, res) => {
      res.json({ card: await currentShoutout(db) });
    }),
  );

  app.post(
    '/overlays/shoutout/done',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = req.body?.id;
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      await finishShoutout(db, id);
      res.json({ ok: true });
    }),
  );

  // The dashboard's "shout out now" box.
  app.post(
    '/overlays/shoutout/queue',
    requireToken,
    asyncHandler(async (req, res) => {
      const login = String(req.body?.login ?? '')
        .trim()
        .replace(/^@/, '');
      if (!/^[A-Za-z0-9_]{1,25}$/.test(login)) {
        return res.status(400).json({ error: 'a Twitch channel name is required' });
      }
      const queued = await enqueueShoutout(db, {
        platform: 'twitch',
        login,
        displayName: login,
        reason: 'manual',
      });
      if (queued) await tickShoutouts(db);
      res.json({ queued, open: connectedOverlayNames().includes('shoutout') });
    }),
  );

  app.get(
    '/overlays/shoutout/friends',
    requireToken,
    asyncHandler(async (_req, res) => {
      res.json(await listFriends(db));
    }),
  );

  app.get(
    '/overlays/shoutout/people',
    requireToken,
    asyncHandler(async (req, res) => {
      res.json(await findPeople(db, String(req.query.q ?? '')));
    }),
  );

  app.post(
    '/overlays/shoutout/friends',
    requireToken,
    asyncHandler(async (req, res) => {
      const { platform, userId } = req.body ?? {};
      if (!(await addFriend(db, String(platform ?? ''), String(userId ?? '')))) {
        return res.status(404).json({ error: 'nobody Croft has seen has that id' });
      }
      res.status(201).json({ ok: true });
    }),
  );

  app.delete(
    '/overlays/shoutout/friends/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      await removeFriend(db, id);
      res.status(204).end();
    }),
  );

  // --- Clips overlay (D5) — BRB filler drawing from Twitch's own clips + locally-uploaded files ---

  // `?orientation=horizontal|vertical` lets a streamer running separate landscape/vertical(Shorts)
  // OBS scenes point each scene's browser source at only the matching upload pool — see
  // clips-snapshot.ts's getClipPool for why Twitch clips are excluded entirely from a
  // vertical-filtered request rather than included-but-tagged-unknown.
  app.get('/overlays/clips/pool', async (req, res) => {
    const orientationRaw = req.query.orientation;
    const orientation = isValidOrientation(orientationRaw) ? orientationRaw : undefined;
    if (orientationRaw !== undefined && !orientation) {
      res.status(400).json({ error: 'orientation must be "horizontal" or "vertical"' });
      return;
    }
    res.json(await getClipPool(db, orientation));
  });

  app.get('/overlays/clips/uploads', async (_req, res) => {
    res.json(await listClipUploads(db));
  });

  app.post(
    '/overlays/clips/uploads',
    requireToken,
    uploadClip.single('file'),
    asyncHandler(async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'a "file" upload is required' });
        return;
      }
      const orientation = isValidOrientation(req.body?.orientation) ? req.body.orientation : null;
      if (!orientation) {
        rmSync(join(CLIPS_DIR, file.filename), { force: true });
        res.status(400).json({ error: 'orientation must be "horizontal" or "vertical"' });
        return;
      }
      const name = String(req.body?.name ?? file.originalname).trim() || file.originalname;
      const row = await createClipUpload(db, {
        name,
        filePath: file.filename,
        orientation,
        durationMs: null, // not probed — see schema.ts's clipUploads comment
      });
      res.status(201).json(row);
    }),
  );

  app.delete(
    '/overlays/clips/uploads/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'id must be an integer' });
        return;
      }
      const deleted = await deleteClipUpload(db, id);
      if (!deleted) return res.status(404).json({ error: 'not found' });
      res.status(204).end();
    }),
  );

  // --- End-credits overlay (D6) — all-time points leaderboard + per-session recap ---

  app.get('/overlays/credits/snapshot', async (_req, res) => {
    res.json(await getCreditsSnapshot(db));
  });

  app.post('/overlays/credits/config', requireToken, async (req, res) => {
    const body = req.body ?? {};
    const patch: Record<string, number> = {};
    for (const key of [
      'topPointsCount',
      'topChattersCount',
      'recentSupportersCount',
      'scrollSpeedPxPerSec',
    ] as const) {
      const value = Number(body[key]);
      if (Number.isFinite(value) && value > 0) patch[key] = Math.floor(value);
    }
    res.json(await updateCreditsConfig(db, patch));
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
      // The stream screens show one of these as their background. Other sites still cannot.
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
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

  // Create/replace a user overlay from pasted HTML — the Dashboard's simple "just write some
  // markup" path, no file upload needed. Always writes the folder+index.html shape (not a bare
  // <name>.html) so a later edit that adds assets via the upload route below lands in the same
  // place discovery.ts already expects. discovery.ts's fs.watch picks this up and updates the
  // `overlays` table itself — nothing here touches that table directly.
  app.post(
    '/overlays/user/:name',
    requireToken,
    asyncHandler(async (req, res) => {
      const { name } = req.params;
      assertValidUserOverlayName(name);
      const html = String(req.body?.html ?? '').trim();
      if (!html) throw new InvalidOverlayNameError('html is required');
      const dir = join(USER_OVERLAYS_DIR, name);
      mkdirSync(dir, { recursive: true });
      await writeFile(join(dir, 'index.html'), html, 'utf8');
      res.status(201).json({ ok: true, name });
    }),
  );

  // Upload one or more files (must include an index.html) for a custom overlay with its own
  // assets — multer's diskStorage destination/filename callbacks above do the actual writing;
  // this handler just validates the batch included an entry point once multer's done.
  app.post(
    '/overlays/user/:name/upload',
    requireToken,
    // Validate the name BEFORE multer runs: its destination() callback validates too, but only
    // per file, so a multipart body with zero file parts used to reach the cleanup below with
    // the raw, URL-decoded `:name` — `..%2F..%2F<dir>` escaped USER_OVERLAYS_DIR.
    (req, _res, next) => {
      try {
        assertValidUserOverlayName(req.params.name);
        next();
      } catch (err) {
        next(err);
      }
    },
    upload.array('files', 30),
    asyncHandler(async (req, res) => {
      const { name } = req.params;
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.some((f) => f.originalname === 'index.html')) {
        // Multer already wrote whatever DID pass validation to disk — remove only what THIS
        // request wrote, so a partial upload (say, a replacement style.css) can't wipe an overlay
        // that already existed. A directory this leaves empty was created by this request's
        // destination() and would never appear anyway (no index.html means resolveEntry() finds
        // nothing), so drop it rather than let it linger.
        for (const f of files) rmSync(f.path, { force: true });
        const dir = join(USER_OVERLAYS_DIR, name);
        if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
        throw new UnsupportedOverlayFileError('upload must include an index.html');
      }
      res.status(201).json({ ok: true, name, files: files.map((f) => f.originalname) });
    }),
  );

  app.delete(
    '/overlays/user/:name',
    requireToken,
    asyncHandler(async (req, res) => {
      const { name } = req.params;
      assertValidUserOverlayName(name);
      if (!existsSync(join(USER_OVERLAYS_DIR, name))) {
        return res.status(404).json({ error: 'overlay not found' });
      }
      rmSync(join(USER_OVERLAYS_DIR, name), { recursive: true, force: true });
      res.status(204).end();
    }),
  );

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

  // Static-serves locally-uploaded clip video files — public (no requireToken), same rationale as
  // tts's /audio/ and /sfx-files/ routes: whatever renders this (the clips overlay's own <video>
  // element, in a browser source with no way to attach a Bearer header) fetches it directly.
  // Filenames are server-generated UUIDs (see clips.ts's clipUploadFilename), not user input, but
  // this still rejects a path-traversal attempt defensively rather than trusting that invariant.
  app.get('/overlays/clips/files/:filename', (req, res) => {
    const { filename } = req.params;
    if (!/^[a-zA-Z0-9_.-]+$/.test(filename) || filename.includes('..')) {
      return res.status(400).send('invalid filename');
    }
    res.sendFile(join(CLIPS_DIR, filename), (err) => {
      if (err) res.status(404).send('clip not found');
    });
  });

  // Before the settings routes: their error handler covers both.
  registerAlertRoutes(app, db, requireToken);
  registerSettingsRoutes(app, db, requireToken);
  registerNowPlayingRoutes(app, db, nowPlaying);

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this, an unhandled
  // rejection from any route above would terminate the process (see packages/twitch/src/http.ts).
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof InvalidOverlayNameError) {
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof UnsupportedOverlayFileError) {
      return res.status(415).json({ error: err.message });
    }
    if (err instanceof UnsupportedClipFileError) {
      return res.status(415).json({ error: err.message });
    }
    if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: req.path?.startsWith('/overlays/clips/')
          ? 'a file exceeds the 200MB clip upload limit'
          : 'a file exceeds the 10MB overlay upload limit',
      });
    }
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
