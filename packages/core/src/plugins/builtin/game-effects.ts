/**
 * Game effects (docs/features/game-effects.md) as action steps:
 *
 *   `game.effect`       backs `!effect` (the menu line) and `!effect <name> [value]`. With
 *                       `params.effect` set it asks for that one, for use in your own actions.
 *   `game.effect.pause` backs `!pausefx`: pause or resume everything. Mods only by its trigger, and
 *                       checked here again for chat.
 */
import { USER_LEVEL_RANK } from '../../conditions.js';
import { askerOf } from '../../game-effects/engine.js';
import { eventRef, isOld } from '../../game-effects/rules.js';
import { gameEffects } from '../../game-effects/service.js';
import { getSettings } from '../../game-effects/store.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

export function registerGameEffectSteps({ db, publisher }: BuiltinStepDeps): void {
  registerActionStep(manifest('game.effect'), {
    type: 'game.effect',
    schema: { type: 'object', properties: { effect: { type: 'string' } } },
    async execute(context, params) {
      const { event } = context;
      // Paid with the bits in the same message; the engine reads those from the event itself.
      if (Number(event.data?.bits) > 0) return { ok: true };
      // Read again after a reconnect, or written in another channel of a Shared Chat.
      if (isOld(event) || event.data?.copiedFromRoom) return { ok: true };
      const fixed = typeof params.effect === 'string' ? params.effect.trim() : '';
      const words = fixed ? fixed.split(/\s+/) : commandArgs(event).filter(Boolean);
      const engine = gameEffects(db, publisher);
      // Two steps with different effects on one event are two requests.
      const ref = fixed ? `${eventRef(event)}:${fixed.slice(0, 40)}` : eventRef(event);
      const answer = await engine.ask(askerOf(event), words, ref);
      if (answer.repeated) return { ok: true };
      const name = await engine.shownName(event.source.displayName || event.source.username);
      await sendChatMessage(publisher, undefined, event, `@${name} ${answer.message}`);
      return { ok: true, output: { queued: answer.requestId !== undefined } };
    },
  });

  registerActionStep(manifest('game.effect.pause'), {
    type: 'game.effect.pause',
    schema: { type: 'object', properties: { paused: { type: 'boolean' } } },
    async execute(context, params) {
      const { event } = context;
      if (isOld(event) || event.data?.copiedFromRoom) return { ok: true };
      const level = askerOf(event).level;
      const fromChat = event.type === 'chat.command' && event.platform !== 'internal';
      if (fromChat && USER_LEVEL_RANK[level] < USER_LEVEL_RANK.moderator) {
        await sendChatMessage(publisher, undefined, event, 'Only mods can do that.');
        return { ok: true };
      }
      const word = fromChat ? commandArgs(event)[0]?.toLowerCase() : undefined;
      const paused =
        typeof params.paused === 'boolean'
          ? params.paused
          : word === 'on' || (word !== 'off' && !(await getSettings(db)).paused);
      await gameEffects(db, publisher).setPaused(paused);
      const message = paused
        ? 'Game effects are paused. What was running is being undone.'
        : 'Game effects are on again.';
      await sendChatMessage(publisher, undefined, event, message);
      return { ok: true, output: { paused } };
    },
  });
}
