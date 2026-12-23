/**
 * REST API — GET /queue, DELETE /queue/:id, POST /queue/skip, /sfx library
 * management (with upload), /voices per-user profile management, /settings,
 * plus static serving of generated/uploaded audio. Consumed by the
 * Dashboard and by chat commands routed through core.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { type Database, pingDb } from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  JSON_API_CSP,
  type Platform,
  requireServiceToken,
  resolveServiceToken,
  securityHeaders,
} from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import multer, { MulterError } from 'multer';
import { AUDIO_CACHE_DIR, contentTypeForFile, getAudioDurationMs, SFX_DIR } from './audio.js';
import type { PlaybackQueue } from './queue.js';
import type { EngineName } from './repo.js';
import * as repo from './repo.js';
import { invalidateEngineCache, invalidateSettingsCache } from './settings-cache.js';

export interface HttpDeps {
  db: Database;
  queue: PlaybackQueue;
  redisPublisher: Redis;
}

const ALLOWED_SFX_EXTENSIONS = new Set(['.mp3', '.wav']);
const CLOUD_ENGINE_NAMES = ['elevenlabs', 'azure', 'google'] as const;

class UnsupportedFileTypeError extends Error {}

function sfxFilename(originalName: string): string {
  const ext = extname(originalName).toLowerCase();
  return `${randomUUID()}${ext}`;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: SFX_DIR,
    filename: (_req, file, cb) => cb(null, sfxFilename(file.originalname)),
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = extname(file.originalname).toLowerCase();
    if (!ALLOWED_SFX_EXTENSIONS.has(ext)) {
      cb(
        new UnsupportedFileTypeError(
          `unsupported file type "${ext || '(none)'}" — allowed: mp3, wav`,
        ),
      );
      return;
    }
    cb(null, true);
  },
});

const log = createLogger('tts');

export function createHttpApp(deps: HttpDeps): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));
  // /audio/ and /sfx-files/ stay public — whatever eventually plays this audio (an overlay's
  // <audio> element, a browser fetch) can't attach a Bearer header the way a REST client can.
  app.use(
    requireServiceToken(resolveServiceToken(), {
      serviceName: 'tts',
      publicPaths: ['/health', '/ready', '/audio/', '/sfx-files/'],
    }),
  );
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'tts', status: 'ok' }));

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable, so k8s stops routing
  // queue/settings/voice traffic to a replica that can't actually process it. See
  // packages/shared/src/readiness.ts.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => deps.redisPublisher.ping() },
    ]),
  );

  // --- Queue ---

  app.get('/queue', (_req, res) => res.json(deps.queue.getState()));

  app.delete('/queue/:id', (req, res) => {
    const removed = deps.queue.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'not found' });
    res.status(204).end();
  });

  app.post('/queue/skip', (_req, res) => {
    deps.queue.skip();
    res.json(deps.queue.getState());
  });

  // A player reports that it finished playing an item (see queue.ts's ack()).
  app.post('/queue/ack', (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string') return res.status(400).json({ error: 'id is required' });
    res.json({ advanced: deps.queue.ack(id) });
  });

  // --- SFX library ---

  app.get(
    '/sfx',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listSfx(deps.db));
    }),
  );

  app.post(
    '/sfx',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file) return res.status(400).json({ error: 'file is required (mp3 or wav)' });
      const name = String(req.body.name ?? req.file.originalname);
      const contentType = contentTypeForFile(req.file.filename);
      const durationMs = await getAudioDurationMs(await readFile(req.file.path), contentType);
      const row = await repo.createSfx(deps.db, {
        name,
        filePath: req.file.filename,
        durationMs,
      });
      res.status(201).json(row);
    }),
  );

  app.delete(
    '/sfx/:id',
    asyncHandler(async (req, res) => {
      const row = await repo.deleteSfx(deps.db, Number(req.params.id));
      if (!row) return res.status(404).json({ error: 'not found' });
      res.status(204).end();
    }),
  );

  // --- Voice profiles ---

  app.get(
    '/voices',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listVoiceProfiles(deps.db));
    }),
  );

  app.post(
    '/voices',
    asyncHandler(async (req, res) => {
      const { platform, userId, username, engine, voiceId } = req.body as {
        platform?: Platform;
        userId?: string;
        username?: string;
        engine?: EngineName;
        voiceId?: string;
      };
      if (!platform || !userId || !engine || !voiceId) {
        return res
          .status(400)
          .json({ error: 'platform, userId, engine, and voiceId are required' });
      }
      const row = await repo.upsertVoiceProfile(deps.db, {
        platform,
        userId,
        username,
        engine,
        voiceId,
      });
      res.status(201).json(row);
    }),
  );

  app.delete(
    '/voices/:id',
    asyncHandler(async (req, res) => {
      const removed = await repo.deleteVoiceProfile(deps.db, Number(req.params.id));
      if (!removed) return res.status(404).json({ error: 'not found' });
      res.status(204).end();
    }),
  );

  // --- Settings (default engine, chat TTS gating, cost control) ---

  app.get(
    '/settings',
    asyncHandler(async (_req, res) => {
      res.json(await repo.getTtsSettings(deps.db));
    }),
  );

  app.post(
    '/settings',
    asyncHandler(async (req, res) => {
      const settings = await repo.getTtsSettings(deps.db);
      const next = {
        defaultEngine: req.body.defaultEngine ?? settings.defaultEngine,
        chatTts: { ...settings.chatTts, ...req.body.chatTts },
        costControl: { ...settings.costControl, ...req.body.costControl },
      };
      await repo.saveTtsSettings(deps.db, next);
      invalidateSettingsCache();
      res.json(next);
    }),
  );

  // Cloud engine credentials — write-only from the client's perspective (never echoed back).
  app.post(
    '/settings/credentials/:engine',
    asyncHandler(async (req, res) => {
      const engine = req.params.engine as (typeof CLOUD_ENGINE_NAMES)[number];
      if (!CLOUD_ENGINE_NAMES.includes(engine)) {
        return res.status(404).json({ error: 'unknown engine' });
      }
      await repo.saveIntegrationCredential(deps.db, `tts-${engine}`, req.body);
      invalidateEngineCache(engine);
      res.status(204).end();
    }),
  );

  // --- Static audio serving ---

  app.get('/audio/:filename', (req, res) => {
    // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile -- filename is stripped of path separators and served with a fixed root directory
    res.sendFile(sanitizedFilename(req.params.filename), { root: AUDIO_CACHE_DIR }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });

  app.get('/sfx-files/:filename', (req, res) => {
    // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile -- filename is stripped of path separators and served with a fixed root directory
    res.sendFile(sanitizedFilename(req.params.filename), { root: SFX_DIR }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof UnsupportedFileTypeError) {
      return res.status(415).json({ error: err.message });
    }
    if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'file exceeds the 20MB SFX upload limit' });
    }
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}

/** Strips any path separators so a filename param can never escape its serving root. */
function sanitizedFilename(name: string): string {
  return name.replace(/[/\\]/g, '');
}
