/**
 * Song requests — an alternate front door onto the same points system (spend points to queue a
 * song). Split out of http.ts (R7 in the engineering review of 2026-08-07's Recommended
 * Refactors). Pure relocation, no logic changes — see routes/actions.ts's own doc comment for the
 * full split rationale. Distinct from routes/queue.ts (the game queue, Tier 3 D4) — same word,
 * unrelated features.
 */
import { asyncHandler } from '@streamtool/shared';
import { isValidYoutubeUrl } from '@streamtool/shared/youtube-url';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import { publishCommand, tryAcquireCooldown } from '../redis.js';
import * as repo from '../repo.js';
import { addSongRequestSchema, validate } from '../validation.js';

// Reserved trigger id for the song-request cooldown — song requests aren't tied to a
// user-authored trigger, but reuse the same variables-backed cooldown mechanism.
const SONG_REQUEST_COOLDOWN_TRIGGER_ID = -1;
const SONG_REQUEST_COST = Number(process.env.SONG_REQUEST_COST ?? 0);
const SONG_REQUEST_COOLDOWN_MS = Number(process.env.SONG_REQUEST_COOLDOWN_MS ?? 0);

export function registerSongQueueRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/songqueue',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listSongQueue(deps.db));
    }),
  );

  app.post(
    '/songqueue',
    validate(addSongRequestSchema),
    asyncHandler(async (req, res) => {
      const { platform, userId, username, query } = req.body;
      // Before the cooldown and the points: only a YouTube link can be played.
      if (!isValidYoutubeUrl(query)) {
        res.status(400).json({ ok: false, error: 'That is not a YouTube link.' });
        return;
      }
      const acquired = await tryAcquireCooldown(
        deps.publisher,
        SONG_REQUEST_COOLDOWN_TRIGGER_ID,
        'per-user',
        userId,
        SONG_REQUEST_COOLDOWN_MS,
      );
      if (!acquired) {
        res.status(429).json({ ok: false, error: 'Song request cooldown active.' });
        return;
      }
      const result = await repo.addSongRequest(
        deps.db,
        platform,
        userId,
        username,
        query,
        SONG_REQUEST_COST,
      );
      if (result.ok) {
        await publishCommand(deps.publisher, {
          target: 'tts',
          type: 'media.play',
          payload: { url: query, songRequestId: result.id, from: { platform, userId } },
        });
      }
      res.status(result.ok ? 201 : 400).json(result);
    }),
  );
}
