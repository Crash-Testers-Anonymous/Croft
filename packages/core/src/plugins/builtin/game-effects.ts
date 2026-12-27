/**
 * Game effects (docs/GAME-EFFECTS.md) as action steps:
 *
 *   `game.effect`       backs `!effect` (the menu line) and `!effect <name> [value]`. With
 *                       `params.effect` set it asks for that one, for use in your own actions.
 *   `game.effect.pause` backs `!pausefx`: pause or resume everything. Mods only by its trigger, and
 *                       checked here again for chat.
 */
import { USER_LEVEL_RANK } from '../../conditions.js';
import { askerOf } from '../../game-effects/engine.js';
import { cleanName } from '../../game-effects/rules.js';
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
      const fixed = typeof params.effect === 'string' ? params.effect.trim() : '';
      const words = fixed ? fixed.split(/\s+/) : commandArgs(event).filter(Boolean);
      const answer = await gameEffects(db, publisher).ask(
        askerOf(event),
        words,
        `event:${event.id}`,
      );
      const name = cleanName(event.source.displayName || event.source.username);
      await sendChatMessage(publisher, undefined, event, `@${name} ${answer.message}`);
      return { ok: true, output: { queued: answer.requestId !== undefined } };
    },
  });

  registerActionStep(manifest('game.effect.pause'), {
    type: 'game.effect.pause',
    schema: { type: 'object', properties: { paused: { type: 'boolean' } } },
    async execute(context, params) {
      const { event } = context;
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
