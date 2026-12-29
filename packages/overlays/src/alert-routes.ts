/** REST API for alert variants and test alerts. */
import type { Database } from '@streamtool/db';
import { asyncHandler } from '@streamtool/shared';
import type { Express, RequestHandler } from 'express';
import { testAlert } from './alert-test.js';
import {
  ALERT_TYPES,
  createVariant,
  deleteVariant,
  isAlertType,
  listVariants,
  updateVariant,
  VARIANT_FIELDS,
} from './alert-variants.js';
import { defaultOf, liveSettings } from './settings.js';
import { refreshViewerFilter } from './viewer-filter.js';
import { pushSettings, pushToOverlay } from './ws-server.js';

export function registerAlertRoutes(
  app: Express,
  db: Database,
  requireToken: RequestHandler,
): void {
  const pushLive = async () => {
    await refreshViewerFilter(db);
    pushSettings('alert-box', await liveSettings(db, 'alert-box'));
  };

  app.get(
    '/overlays/alerts/variants',
    asyncHandler(async (_req, res) => {
      res.json({
        types: ALERT_TYPES,
        schema: VARIANT_FIELDS.map((f) => ({ ...f, default: defaultOf(f) })),
        variants: await listVariants(db),
      });
    }),
  );

  app.post(
    '/overlays/alerts/variants',
    requireToken,
    asyncHandler(async (req, res) => {
      const row = await createVariant(db, req.body ?? {});
      await pushLive();
      res.status(201).json(row);
    }),
  );

  app.put(
    '/overlays/alerts/variants/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      const row = await updateVariant(db, id, req.body ?? {});
      if (!row) return res.status(404).json({ error: 'not found' });
      await pushLive();
      res.json(row);
    }),
  );

  app.delete(
    '/overlays/alerts/variants/:id',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      if (!(await deleteVariant(db, id))) return res.status(404).json({ error: 'not found' });
      await pushLive();
      res.status(204).end();
    }),
  );

  // Not /overlays/alerts/test: /overlays/:name/test would take it.
  app.post(
    '/overlays/alerts/test-fire',
    requireToken,
    asyncHandler(async (req, res) => {
      const { eventType, variantId, amount, unit } = req.body ?? {};
      if (!isAlertType(eventType)) return res.status(400).json({ error: 'unknown alert type' });
      const event = testAlert(
        String(eventType),
        Number(amount) || 0,
        Number(variantId) || null,
        String(unit ?? ''),
      );
      res.json({ ok: true, delivered: pushToOverlay('alert-box', event.type, event.data) });
    }),
  );
}
