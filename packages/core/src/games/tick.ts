/**
 * The game clock: ends rounds whose time is up and starts the next queued wheel spin. Rounds and
 * their deadlines live in Postgres, so a restart picks up where it left off.
 */
import { gameEvents, gamePlays, gameRounds } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, inArray, lt, sql } from 'drizzle-orm';
import { settleBoss } from './boss.js';
import { clock, type GameDeps } from './common.js';
import { settleGuess } from './guess.js';
import { settleHeist } from './heist.js';
import { flushPlays } from './plays.js';
import { promoteSpin, type RunAction, settleWheel } from './wheel.js';

const log = createLogger('core');
/** Limits look back one hour; anything older is only taking up room. */
const PLAY_HISTORY_MS = 24 * 3600_000;

export async function tickGames(deps: GameDeps, runAction: RunAction): Promise<void> {
  const jobs: [string, () => Promise<unknown>][] = [
    ['wheel', () => settleWheel(deps, runAction).then(() => promoteSpin(deps))],
    ['boss', () => settleBoss(deps)],
    ['heist', () => settleHeist(deps)],
    ['guess', () => settleGuess(deps)],
    ['plays', () => flushPlays(deps)],
  ];
  // One game failing (a linked action, say) must not stop the others' clocks.
  for (const [game, job] of jobs) {
    await job().catch((err) => log.error('game timer failed', { error: err, game }));
  }
}

/** Finished rounds are history nobody reads after a month; their players go with them. */
export const ROUND_HISTORY_MS = 30 * 24 * 3600_000;

export async function pruneGameData(deps: GameDeps): Promise<void> {
  const before = (age: number) => new Date(clock(deps).getTime() - age);
  await deps.db.delete(gamePlays).where(lt(gamePlays.createdAt, before(PLAY_HISTORY_MS)));
  await deps.db.delete(gameEvents).where(lt(gameEvents.createdAt, before(PLAY_HISTORY_MS)));
  await deps.db.delete(gameRounds).where(
    and(
      inArray(gameRounds.status, ['done', 'cancelled']),
      lt(gameRounds.endedAt, before(ROUND_HISTORY_MS)),
      // A prize still owed stays until its action has been started.
      sql`${gameRounds.secret}->>'actionPending' IS DISTINCT FROM 'true'`,
    ),
  );
}

/** Returns the stop function. */
export function startGameLoop(deps: GameDeps, runAction: RunAction): () => void {
  let busy = false;
  const tick = setInterval(() => {
    if (busy) return;
    busy = true;
    tickGames(deps, runAction).finally(() => {
      busy = false;
    });
  }, 1000);
  const clean = () => {
    pruneGameData(deps).catch((err) => log.error('could not prune game data', { error: err }));
  };
  clean();
  const prune = setInterval(clean, 3600_000);
  return () => {
    clearInterval(tick);
    clearInterval(prune);
  };
}
