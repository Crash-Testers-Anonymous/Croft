/**
 * Thin query helpers over packages/db. Keeps SQL out of the trigger/action engine and executor
 * so those stay readable.
 *
 * Split into one file per domain (actions, variables, counters, loyalty, viewers, settings,
 * quotes, sessions, logs) under ./repo/ rather than one 924-line file — each domain's queries
 * only ever change together, and a reviewer/contributor working on, say, the loyalty system no
 * longer needs to scroll past counters/quotes/session-tracking code to get there. Every existing
 * call site does `import * as repo from './repo.js'` (executor.ts, http.ts, scheduler.ts,
 * logging.ts, index.ts, and every plugins/builtin/*.ts file) — this barrel re-exports every
 * domain module's exports under that same `repo.*` namespace unchanged, so the split is purely
 * internal organization, not a change to any call site's `repo.xyz(...)` shape.
 */
export * from './repo/actions.js';
export * from './repo/automod.js';
export * from './repo/avatars.js';
export * from './repo/bingo.js';
export * from './repo/catch.js';
export * from './repo/counters.js';
export * from './repo/drop.js';
export * from './repo/logs.js';
export * from './repo/loyalty.js';
export * from './repo/queue.js';
export * from './repo/quotes.js';
export * from './repo/raffles.js';
export * from './repo/screen.js';
export * from './repo/sessions.js';
export * from './repo/settings.js';
export * from './repo/variables.js';
export * from './repo/viewers.js';
