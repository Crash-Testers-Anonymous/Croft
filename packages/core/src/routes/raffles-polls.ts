/**
 * Raffle + poll dashboard API (Tier 3 D1). Split out of http.ts (R7 in
 * the engineering review of 2026-08-07's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale. Raffles and
 * polls share one file here, matching repo/raffles.ts's own combined module — they're the same
 * "timed sub-weighted draw" feature shape with two different UIs on top.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import * as rafflesPolls from '../raffles-polls.js';
import * as repo from '../repo.js';
import { createPollSchema, createRaffleSchema, validate } from '../validation.js';

export function registerRafflesAndPollsRoutes(app: Express, deps: ExecutorDeps): void {
  const say = rafflesPolls.sayEverywhere(deps);

  // --- Raffles ---

  app.get(
    '/raffles/open',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      const entries = raffle ? await repo.getRaffleEntries(deps.db, raffle.id) : [];
      res.json({ raffle, entries });
    }),
  );

  app.post(
    '/raffles',
    validate(createRaffleSchema),
    asyncHandler(async (req, res) => {
      const raffle = await rafflesPolls.openRaffle(deps, req.body, say);
      res.status(raffle ? 201 : 409).json(raffle ?? { error: 'A raffle is already open.' });
    }),
  );

  app.post(
    '/raffles/open/close',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      if (!raffle) {
        res.status(404).json({ error: 'No open raffle.' });
        return;
      }
      const closed = await rafflesPolls.closeRaffle(deps, raffle, say);
      // null: the time ran out, or somebody else closed it, at this same moment.
      res.status(closed ? 200 : 404).json(closed ?? { error: 'No open raffle.' });
    }),
  );

  app.post(
    '/raffles/open/cancel',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      if (!raffle) {
        res.status(404).json({ error: 'No open raffle.' });
        return;
      }
      await rafflesPolls.cancelRaffle(deps, raffle, say);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/raffles/history',
    asyncHandler(async (_req, res) => {
      res.json(await repo.getRafflesForHistory(deps.db));
    }),
  );

  // --- Polls ---

  app.get(
    '/polls/open',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      const votes = poll ? await repo.getPollVotes(deps.db, poll.id) : [];
      res.json({ poll, votes });
    }),
  );

  app.post(
    '/polls',
    validate(createPollSchema),
    asyncHandler(async (req, res) => {
      const options = (req.body.options ?? []).map(String).filter(Boolean);
      if (options.length < 2) {
        res.status(400).json({ error: 'A poll needs at least 2 options.' });
        return;
      }
      const poll = await rafflesPolls.openPoll(deps, { ...req.body, options }, say);
      res.status(poll ? 201 : 409).json(poll ?? { error: 'A poll is already open.' });
    }),
  );

  app.post(
    '/polls/open/close',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      if (!poll) {
        res.status(404).json({ error: 'No open poll.' });
        return;
      }
      const closed = await rafflesPolls.closePoll(deps, poll, say);
      // null: the time ran out, or somebody else closed it, at this same moment.
      res.status(closed ? 200 : 404).json(closed ?? { error: 'No open poll.' });
    }),
  );

  app.post(
    '/polls/open/cancel',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      if (!poll) {
        res.status(404).json({ error: 'No open poll.' });
        return;
      }
      await rafflesPolls.cancelPoll(deps, poll, say);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/polls/history',
    asyncHandler(async (_req, res) => {
      res.json(await repo.getPollsForHistory(deps.db));
    }),
  );
}
