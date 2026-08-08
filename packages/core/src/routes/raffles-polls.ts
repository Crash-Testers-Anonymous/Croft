/**
 * Raffle + poll dashboard API (Tier 3 D1). Split out of http.ts (R7 in
 * docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale. Raffles and
 * polls share one file here, matching repo/raffles.ts's own combined module — they're the same
 * "timed sub-weighted draw" feature shape with two different UIs on top.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import * as repo from '../repo.js';
import { createPollSchema, createRaffleSchema, validate } from '../validation.js';

export function registerRafflesAndPollsRoutes(app: Express, deps: ExecutorDeps): void {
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
      const { name, winnerCount, subMultiplier, entryCost, durationSeconds } = req.body;
      const raffle = await repo.createRaffle(deps.db, {
        name: name ?? 'Raffle',
        winnerCount: Math.max(1, Math.floor(Number(winnerCount ?? 1))),
        subMultiplier: Math.max(1, Number(subMultiplier ?? 1)),
        entryCost: entryCost ?? null,
        durationSeconds: durationSeconds ?? null,
        endsAt: durationSeconds
          ? new Date(Date.now() + Math.max(0, Number(durationSeconds)) * 1000)
          : null,
        winnerMessage: null,
      });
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
      const entries = await repo.getRaffleEntries(deps.db, raffle.id);
      const winners =
        entries.length > 0 ? repo.drawWeightedWinners(entries, raffle.winnerCount) : [];
      const closed = await repo.closeRaffle(deps.db, raffle.id);
      res.json({ raffle: closed, winners, entries });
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
      await repo.cancelRaffle(deps.db, raffle.id);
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
      const { question, options, subMultiplier, durationSeconds } = req.body;
      const poll = await repo.createPoll(deps.db, {
        question: question ?? 'Poll',
        options: Array.isArray(options) ? options.map(String).filter(Boolean) : [],
        subMultiplier: Math.max(1, Number(subMultiplier ?? 1)),
        durationSeconds: durationSeconds ?? null,
        endsAt: durationSeconds
          ? new Date(Date.now() + Math.max(0, Number(durationSeconds)) * 1000)
          : null,
        allowMultiple: false,
      });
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
      const votes = await repo.getPollVotes(deps.db, poll.id);
      const totals = repo.computePollResults(poll, votes);
      const closed = await repo.closePoll(deps.db, poll.id);
      res.json({ poll: closed, totals });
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
      await repo.cancelPoll(deps.db, poll.id);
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
