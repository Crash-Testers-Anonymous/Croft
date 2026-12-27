/**
 * The game clock: ends rounds whose time is up and starts the next queued wheel spin. Rounds and
 * their deadlines live in Postgres, so a restart picks up where it left off.
 */
import { gamePlays } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { lt } from 'drizzle-orm';
import { settleBoss } from './boss.js';
import { clock, type GameDeps } from './common.js';
import { settleGuess } from './guess.js';
import { settleHeist } from './heist.js';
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
  ];
  // One game failing (a linked action, say) must not stop the others' clocks.
  for (const [game, job] of jobs) {
    await job().catch((err) => log.error('game timer failed', { error: err, game }));
  }
}

export async function pruneGamePlays(deps: GameDeps): Promise<void> {
  await deps.db
    .delete(gamePlays)
    .where(lt(gamePlays.createdAt, new Date(clock(deps).getTime() - PLAY_HISTORY_MS)));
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
  const prune = setInterval(() => {
    pruneGamePlays(deps).catch((err) => log.error('could not prune game plays', { error: err }));
  }, 3600_000);
  return () => {
    clearInterval(tick);
    clearInterval(prune);
  };
}
