/** REST API for overlay settings and the asset store. */
import { join } from 'node:path';
import { type Database, THEME_SETTINGS } from '@streamtool/db';
import { asyncHandler } from '@streamtool/shared';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import multer, { MulterError } from 'multer';
import {
  ASSETS_DIR,
  AssetError,
  createAsset,
  deleteAsset,
  listAssets,
  MAX_ASSET_BYTES,
} from './assets.js';
import { OVERLAY_SETTINGS } from './registry.js';
import {
  getSettings,
  InvalidSettingError,
  liveSettings,
  saveSettings,
  settingsSchema,
} from './settings.js';
import { refreshGoals } from './support-tracker.js';
import { refreshTheme } from './theme.js';
import { refreshViewerFilter } from './viewer-filter.js';
import { pushSettings, reloadOverlays } from './ws-server.js';

// In memory so the content can be checked before anything is written.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ASSET_BYTES, files: 1 },
});

export function registerSettingsRoutes(
  app: Express,
  db: Database,
  requireToken: RequestHandler,
): void {
  app.get(
    '/overlays/settings',
    asyncHandler(async (_req, res) => {
      const list = await Promise.all(
        Object.entries(OVERLAY_SETTINGS).map(async ([overlay, schema]) => ({
          overlay,
          schema,
          values: await getSettings(db, overlay),
        })),
      );
      res.json(list);
    }),
  );

  app.post(
    '/overlays/settings/:overlay',
    requireToken,
    asyncHandler(async (req, res) => {
      const { overlay } = req.params;
      if (!settingsSchema(overlay)) {
        return res.status(404).json({ error: 'this overlay has no settings' });
      }
      const values = await saveSettings(db, overlay, req.body ?? {});
      if (overlay === 'alert-box') await refreshViewerFilter(db);
      if (overlay === THEME_SETTINGS) {
        await refreshTheme(db);
        reloadOverlays();
      }
      pushSettings(overlay, await liveSettings(db, overlay));
      // A new target or switch changes the bars at once.
      if (overlay === 'goals') await refreshGoals(db);
      res.json({ values });
    }),
  );

  app.get(
    '/overlays/assets',
    asyncHandler(async (_req, res) => {
      res.json(await listAssets(db));
    }),
  );

  app.post(
    '/overlays/assets',
    requireToken,
    upload.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file) return res.status(400).json({ error: 'a "file" upload is required' });
      res.status(201).json(await createAsset(db, req.file.originalname, req.file.buffer));
    }),
  );

  app.delete(
    '/overlays/assets/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      if (!(await deleteAsset(db, id))) return res.status(404).json({ error: 'not found' });
      // Open overlays still hold the deleted file's URL.
      for (const overlay of Object.keys(OVERLAY_SETTINGS)) {
        pushSettings(overlay, await liveSettings(db, overlay));
      }
      res.status(204).end();
    }),
  );

  // Public like the clip files: a browser source cannot send a header for <img>/<audio>/<video>.
  app.get('/overlays/assets/files/:fileName', (req, res) => {
    const { fileName } = req.params;
    if (!/^[a-zA-Z0-9_.-]+$/.test(fileName) || fileName.includes('..')) {
      return res.status(400).send('invalid file name');
    }
    res.sendFile(join(ASSETS_DIR, fileName), (err) => {
      if (err && !res.headersSent) res.status(404).send('asset not found');
    });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof InvalidSettingError) return res.status(400).json({ error: err.message });
    if (err instanceof AssetError) return res.status(err.status).json({ error: err.message });
    if (err instanceof MulterError && _req.path.startsWith('/overlays/assets')) {
      return res.status(413).json({ error: 'the file is too large' });
    }
    next(err);
  });
}
