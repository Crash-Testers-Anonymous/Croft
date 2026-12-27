/** Screen effects on the emote-fx overlay. Any trigger or reward-linked action can use them. */
import { publishCommand } from '../../redis.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, chatMessageText, commandArgs, manifest } from './shared.js';

export const EFFECTS = ['confetti', 'fireworks', 'hearts', 'kappagen'] as const;

export function registerEffectSteps({ publisher }: BuiltinStepDeps): void {
  const register = (
    type: string,
    properties: Record<string, unknown>,
    effectOf: (params: Record<string, unknown>) => string,
  ) =>
    registerActionStep(manifest(type), {
      type,
      schema: { type: 'object', properties },
      async execute(context, params) {
        const effect = effectOf(params);
        if (!(EFFECTS as readonly string[]).includes(effect)) {
          return { ok: false, error: `effect must be one of ${EFFECTS.join(', ')}` };
        }
        const data = context.event.data as Record<string, unknown>;
        const seconds = Number(params.seconds);
        const text = String(data.rawText ?? '') || chatMessageText(context.event);
        await publishCommand(publisher, {
          target: 'overlays',
          type: 'overlay.trigger',
          payload: {
            overlay: 'emote-fx',
            type: 'fx.start',
            data: {
              effect,
              seconds: seconds >= 1 ? Math.min(seconds, 30) : undefined,
              platform: context.event.platform,
              userId: context.event.source.userId,
              userLevel: data.userLevel,
              // The emotes in the message that asked; other events have none.
              text: text || undefined,
              emoteOffsets: data.emoteOffsets,
            },
          },
        });
        return { ok: true };
      },
    });

  // The card on the shoutout overlay, one at a time. The channel: params.user, else the first
  // word after the command, else whoever raided.
  registerActionStep(manifest('shoutout.card'), {
    type: 'shoutout.card',
    schema: { type: 'object', properties: { user: { type: 'string' } } },
    async execute(context, params) {
      const { event } = context;
      const raid = event.type === 'raid';
      const login = String(
        params.user ?? commandArgs(event)[0] ?? (raid ? event.source.username : ''),
      ).replace(/^@/, '');
      if (!login) return { ok: false, error: 'no channel name to shout out' };
      await publishCommand(publisher, {
        target: 'overlays',
        type: 'shoutout.request',
        payload: {
          platform: event.platform === 'internal' ? 'twitch' : event.platform,
          login,
          userId: raid && !params.user ? event.source.userId : undefined,
        },
      });
      return { ok: true };
    },
  });

  register('fx.kappagen', {}, () => 'kappagen');
  register(
    'fx.start',
    { effect: { type: 'string', enum: [...EFFECTS] }, seconds: { type: 'number' } },
    (params) => String(params.effect ?? 'confetti'),
  );
}
