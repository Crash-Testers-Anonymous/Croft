/**
 * Zod request-body validation for core's REST API (H4 in the engineering review — live-fuzzed:
 * `POST /actions` with `{}`/`{"name": null}` returned raw 500s instead of 400, and
 * `{"name": ["a"]}`/`{"name": {"a": 1}}` returned 201 with the array/object silently coerced by
 * the pg driver into the varchar column as the string `{"a"}`/`{"a":1}` — a value TypeScript's
 * `name: string` says is impossible, which is exactly how "impossible" production bugs are born).
 *
 * One schema per mutating route below, applied via `validate(schema)` ahead of the route handler.
 * Every schema parses into the shape the handler already expects, so the handlers stay unchanged
 * except reading already-validated `req.body` instead of trusting raw input — `validate` replaces
 * `req.body` with Zod's parsed (defaulted/coerced-where-declared) output, and rejects anything
 * else with 400 before the handler runs at all.
 */
import { YOUTUBE_TITLE_MAX } from '@streamtool/shared/youtube-title';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { isCron } from './cron.js';

/** Returns Express-shaped middleware that parses `req.body` against `schema`, replacing it with
 * the validated/defaulted result on success or responding 400 with Zod's own error detail on
 * failure — the mechanical fix H4 asks for, applied per route rather than once globally, since
 * every route's shape is different and Zod has no way to guess it. */
export function validate(schema: z.ZodType) {
  const check = (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: 'invalid request body', details: result.error.flatten() });
      return;
    }
    req.body = result.data;
    next();
  };
  // scripts/openapi.test.ts reads it from the route for the API docs.
  return Object.assign(check, { schema });
}

// --- Actions / triggers / action steps ---

export const createActionSchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  enabled: z.boolean().optional(),
});

export const updateActionSchema = z.object({
  name: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  description: z.string().nullable().optional(),
});

export const updateActionStepsSchema = z.object({
  steps: z
    .array(
      z.object({
        stepType: z.string().min(1),
        params: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .default([]),
});

export const updateActionTriggerSchema = z.object({
  triggerType: z.enum(['event', 'timer']).optional(),
  // Recursive condition-tree structure (see plugins/dispatch.ts / conditions.ts) — not modeled
  // field-by-field in this pass; findDangerousRegexPatterns already inspects it for the one
  // specific danger (catastrophic-backtracking regex) that matters at this boundary. Still typed
  // as a plain object/null rather than `z.unknown()` outright, so a bare string/number/array body
  // (the exact class of type-confusion bug this file exists to catch) is rejected here too.
  conditionTree: z.record(z.string(), z.unknown()).nullable().optional(),
  cooldownMs: z.number().int().min(0).optional(),
  cooldownScope: z.enum(['global', 'per-user']).optional(),
  // Only required/used when triggerType === 'timer' — kept optional at the schema level (a
  // conditional cross-field requirement isn't worth a .superRefine here) since the handler
  // already only reads these inside the `triggerType === 'timer'` branch.
  intervalMs: z.number().int().positive().nullable().optional(),
  cronExpr: z.string().max(128).refine(isCron, 'not a cron expression').nullable().optional(),
});

export const testFireSchema = z.object({
  data: z.record(z.string(), z.unknown()).optional(),
});

// --- Stream info ---

export const updateStreamTitleSchema = z.object({
  title: z.string().trim().min(1, 'title is required').max(140),
  game: z.string().trim().max(100).optional(),
  verticalTitle: z
    .string()
    .trim()
    .refine(
      (title) => [...title].length <= YOUTUBE_TITLE_MAX,
      `the vertical title can have at most ${YOUTUBE_TITLE_MAX} characters, the most YouTube takes`,
    )
    .optional(),
  createIfNone: z.boolean().optional(),
  createVertical: z.boolean().optional(),
  broadcastId: z.string().max(64).optional(),
  startAt: z.iso.datetime().optional(),
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
});

// --- Variables ---

export const setVariableSchema = z.object({
  value: z.unknown(),
  userId: z.string().optional(),
});

// --- Loyalty / redemption store ---

export const redeemStoreItemSchema = z.object({
  platform: z.string().min(1),
  userId: z.string().min(1),
  username: z.string().min(1),
});

export const adjustLoyaltySchema = z.object({
  delta: z
    .number()
    .finite()
    .refine((n) => n !== 0, 'delta must be a non-zero number'),
  username: z.string().optional(),
});

// --- Counters ---

export const createCounterSchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  resetOnGameChange: z.boolean().optional(),
});

export const adjustCounterSchema = z.object({
  delta: z
    .number()
    .finite()
    .refine((n) => n !== 0, 'delta must be a non-zero number'),
});

// --- Song requests ---

export const addSongRequestSchema = z.object({
  platform: z.string().min(1),
  userId: z.string().min(1),
  username: z.string().min(1),
  query: z.string().trim().min(1),
});

// --- Raffles / polls ---

export const createRaffleSchema = z.object({
  name: z.string().trim().min(1).optional(),
  winnerCount: z.number().int().positive().optional(),
  subMultiplier: z.number().positive().optional(),
  entryCost: z.number().int().nonnegative().nullable().optional(),
  durationSeconds: z.number().int().positive().nullable().optional(),
});

export const createPollSchema = z.object({
  question: z.string().trim().min(1).optional(),
  options: z.array(z.string()).optional(),
  subMultiplier: z.number().positive().optional(),
  durationSeconds: z.number().int().positive().nullable().optional(),
});

// --- Game queue ---

export const queueRemoveSchema = z.object({
  username: z.string().trim().min(1, 'username is required'),
});

export const queueConfigSchema = z.object({
  maxSize: z.number().int().positive('maxSize must be a positive number'),
});
