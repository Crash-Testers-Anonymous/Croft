/** Switching games on and off, their settings, and stopping what is running. */
import { actionSteps, actions, gameRounds, gameSettings } from '@streamtool/db';
import {
  GAME_IDS,
  GAMES,
  type GameId,
  type GameSettings,
  resolveGameSettings,
} from '@streamtool/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { publishActionsChanged } from '../redis.js';
import { invalidateActionCache } from '../repo/actions.js';
import { finishBoss } from './boss.js';
import { clock, endRound, type GameDeps, getSettings, pushRound, type Round } from './common.js';
import { GUESS_GAMES } from './guess.js';
import { refundHeist } from './heist.js';

/** The seeded command actions of each game: `!name` running one of these steps. */
const COMMAND_STEPS: Record<string, string> = {
  spin: 'wheel.spin',
  boss: 'boss.start',
  attack: 'boss.attack',
  heist: 'heist.join',
  slots: 'slots.play',
  fish: 'fishing.cast',
  wordgame: 'word.start',
  trivia: 'trivia.start',
  emotegame: 'emote.start',
  whosthat: 'pokemon.start',
  guess: 'guess.submit',
};

async function setCommandsEnabled(deps: GameDeps, game: GameId, enabled: boolean): Promise<void> {
  let guessInUse = false;
  if (!enabled) {
    for (const other of GUESS_GAMES) {
      if (other !== game && (await getSettings(deps.db, other)).enabled) guessInUse = true;
    }
  }
  for (const command of GAMES[game].commands) {
    // !guess is shared, so it stays while any guessing game is on.
    if (command === 'guess' && !enabled && guessInUse) continue;
    const rows = await deps.db
      .select({ id: actions.id })
      .from(actions)
      .innerJoin(actionSteps, eq(actionSteps.actionId, actions.id))
      .where(
        and(eq(actions.name, `!${command}`), eq(actionSteps.stepType, COMMAND_STEPS[command])),
      );
    if (rows.length === 0) continue;
    await deps.db
      .update(actions)
      .set({ enabled, updatedAt: new Date() })
      .where(
        inArray(
          actions.id,
          rows.map((r) => r.id),
        ),
      );
  }
  invalidateActionCache();
  await publishActionsChanged(deps.publisher);
}

export async function saveSettings(
  deps: GameDeps,
  game: GameId,
  patch: Partial<GameSettings>,
): Promise<GameSettings> {
  const current = await getSettings(deps.db, game);
  // Stored flat, one key per field; resolveGameSettings clamps whatever was sent.
  const next = resolveGameSettings(game, {
    enabled: patch.enabled ?? current.enabled,
    config: { ...current.values, ...patch.values, emotes: patch.emotes ?? current.emotes },
  });
  const config = { ...next.values, emotes: next.emotes };
  await deps.db
    .insert(gameSettings)
    .values({ game, enabled: next.enabled, config })
    .onConflictDoUpdate({
      target: gameSettings.game,
      set: { enabled: next.enabled, config, updatedAt: new Date() },
    });
  if (next.enabled !== current.enabled) {
    await setCommandsEnabled(deps, game, next.enabled);
    if (!next.enabled) await cancelGame(deps, game);
  }
  return next;
}

export async function listSettings(deps: GameDeps): Promise<Record<GameId, GameSettings>> {
  const all = await Promise.all(
    GAME_IDS.map(async (id) => [id, await getSettings(deps.db, id)] as const),
  );
  return Object.fromEntries(all) as Record<GameId, GameSettings>;
}

/** Stops a game's running and waiting rounds, giving back whatever was staked. */
export async function cancelGame(deps: GameDeps, game: GameId): Promise<number> {
  const now = clock(deps);
  const cancelled = await deps.db.transaction(async (tx) => {
    const rounds = await tx
      .select()
      .from(gameRounds)
      .where(and(eq(gameRounds.game, game), inArray(gameRounds.status, ['open', 'queued'])))
      .for('update');
    const done: Round[] = [];
    for (const round of rounds) {
      if (game === 'boss') {
        done.push(await finishBoss(tx, round, 'cancelled', 0, now));
        continue;
      }
      // Once the crew is escaping the heist has already been paid out.
      const settled = game === 'heist' && round.state.phase !== 'joining';
      if (game === 'heist' && !settled) await refundHeist(tx, round.id);
      done.push(await endRound(tx, round, { phase: 'cancelled' }, now, 'cancelled'));
    }
    return done;
  });
  for (const round of cancelled) await pushRound(deps, round);
  return cancelled.length;
}
