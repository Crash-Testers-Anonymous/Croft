/** Voice triggers for the dashboard, and the sentences its microphone page heard. */
import { voiceTriggers } from '@streamtool/db';
import { asyncHandler, VOICE_MODES, VOICE_WORDS_MAX } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { z } from 'zod';
import type { ExecutorDeps } from '../executor.js';
import { validate } from '../validation.js';
import { hearVoice, listVoiceTriggers, matchVoice } from '../voice.js';

const text = z.string().trim().min(1).max(100);
const triggerSchema = z.object({
  name: text,
  enabled: z.boolean().default(true),
  mode: z.enum(VOICE_MODES),
  words: z
    .array(z.object({ value: text, forms: z.array(text).min(1).max(20) }))
    .min(1, 'at least one word is required')
    .max(VOICE_WORDS_MAX),
  exceptions: z.array(text).max(200).default([]),
  cooldownSeconds: z.number().int().min(0).max(3600).default(0),
  actionId: z.number().int().nullable(),
});
const saidSchema = z.object({ text: z.string().trim().min(1).max(500) });

export function registerVoiceRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/voice/triggers',
    asyncHandler(async (_req, res) => {
      res.json(await listVoiceTriggers(deps.db));
    }),
  );

  app.post(
    '/voice/triggers',
    validate(triggerSchema),
    asyncHandler(async (req, res) => {
      const [row] = await deps.db.insert(voiceTriggers).values(req.body).returning();
      res.status(201).json(row);
    }),
  );

  app.put(
    '/voice/triggers/:id',
    validate(triggerSchema),
    asyncHandler(async (req, res) => {
      const [row] = await deps.db
        .update(voiceTriggers)
        .set(req.body)
        .where(eq(voiceTriggers.id, Number(req.params.id) || 0))
        .returning();
      if (!row) return res.status(404).json({ error: 'no such voice trigger' });
      res.json(row);
    }),
  );

  app.delete(
    '/voice/triggers/:id',
    asyncHandler(async (req, res) => {
      await deps.db.delete(voiceTriggers).where(eq(voiceTriggers.id, Number(req.params.id) || 0));
      res.json({ ok: true });
    }),
  );

  // Says what would run, and runs nothing.
  app.post(
    '/voice/test',
    validate(saidSchema),
    asyncHandler(async (req, res) => {
      res.json({ heard: await matchVoice(deps.db, req.body.text) });
    }),
  );

  app.post(
    '/voice/heard',
    validate(saidSchema),
    asyncHandler(async (req, res) => {
      res.json({ heard: await hearVoice(deps, req.body.text) });
    }),
  );
}
