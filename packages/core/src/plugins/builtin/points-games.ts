/** Action steps for the points games. The games themselves live in ../../games/. */
import { GAME_IDS, type GameId, type StreamEvent } from '@streamtool/shared';
import { attackBoss, startBoss } from '../../games/boss.js';
import { type GameDeps, refuse } from '../../games/common.js';
import { cancelGame } from '../../games/control.js';
import { castLine } from '../../games/fishing.js';
import { type GuessGame, startGuessGame, submitGuess } from '../../games/guess.js';
import { joinHeist } from '../../games/heist.js';
import { playSlots } from '../../games/slots.js';
import { spinWheel } from '../../games/wheel.js';
import { actionStepRegistry, registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest } from './shared.js';

/** Chat args, or the text a viewer typed into a channel-point reward. */
function typedText(event: StreamEvent): string {
  const args = commandArgs(event);
  if (args.length > 0) return args.join(' ');
  return String((event.data as { userInput?: unknown } | undefined)?.userInput ?? '');
}

export function registerPointsGameSteps({ db, publisher }: BuiltinStepDeps): void {
  const deps: GameDeps = { db, publisher };

  const add = (
    type: string,
    schema: Record<string, unknown>,
    run: (event: StreamEvent, params: Record<string, unknown>) => Promise<unknown>,
  ) => {
    if (actionStepRegistry.has(type)) return;
    registerActionStep(manifest(type), {
      type,
      schema: { type: 'object', properties: schema },
      async execute(context, params) {
        await run(context.event, params);
        return { ok: true };
      },
    });
  };

  /** A start that could not happen is told to whoever asked, unless the game is just off. */
  const report = async (event: StreamEvent, result: { ok: boolean; error?: string }) => {
    if (result.ok || !result.error || result.error.endsWith('switched off.')) return;
    if (event.platform !== 'internal') await refuse(deps, event, result.error);
  };

  add('wheel.spin', { wheel: { type: 'string' } }, async (event, params) => {
    const name = String(params.wheel ?? '').trim() || commandArgs(event).join(' ');
    const depth = Number((event.data as { wheelDepth?: number }).wheelDepth ?? 0);
    await report(event, await spinWheel(deps, event, { name: name || undefined, depth }));
  });
  add('boss.start', { name: { type: 'string' } }, async (event, params) => {
    const name = String(params.name ?? '') || commandArgs(event).join(' ');
    await report(event, await startBoss(deps, event, name));
  });
  add('boss.attack', {}, (event) => attackBoss(deps, event));
  add('heist.join', {}, (event) => joinHeist(deps, event, typedText(event).split(' ')[0]));
  add('slots.play', {}, (event) => playSlots(deps, event, typedText(event).split(' ')[0]));
  add('fishing.cast', {}, (event) => castLine(deps, event));
  for (const game of ['word', 'trivia', 'emote', 'pokemon'] as GuessGame[]) {
    add(`${game}.start`, {}, async (event) =>
      report(event, await startGuessGame(deps, event, game)),
    );
  }
  add('guess.submit', {}, (event) => submitGuess(deps, event, typedText(event)));
  add('game.cancel', { game: { type: 'string', enum: [...GAME_IDS] } }, async (_event, params) => {
    if (GAME_IDS.includes(params.game as GameId)) await cancelGame(deps, params.game as GameId);
  });
}
