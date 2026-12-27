/**
 * `subathon.control` — backs `!subathon start [time] | pause | resume | add <time> | stop`. A
 * step param (`command`, `duration`) wins over the chat arguments, so an action can, say, add time
 * on a channel point redemption.
 */
import {
  controlSubathon,
  getCountdown,
  getSubathon,
  parseDuration,
  type SubathonCommand,
  setCountdown,
  subathonSnapshot,
} from '@streamtool/db';
import { formatDuration, type UserLevel } from '@streamtool/shared';
import { publishCommand } from '../../redis.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const USAGE =
  'Usage: !subathon start [time] | pause | resume | add <time> | stop (time: 5m, 1h30m)';

export function parseSubathonArgs(command: string, time: string): SubathonCommand | null {
  const ms = time ? parseDuration(time) : null;
  if (time && ms === null) return null;
  if (command === 'pause' || command === 'resume' || command === 'stop') return { command };
  if (command === 'start') return { command, ms: ms ?? undefined };
  if (command === 'add' && ms) return { command, ms };
  return null;
}

export function registerStreamTimerSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  async function pushOverlay(overlay: string, type: string, data: object): Promise<void> {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay, type, data },
    });
  }

  // `!countdown 10m | off` — the time on the starting soon, BRB and ending screens.
  registerActionStep(manifest('countdown.control'), {
    type: 'countdown.control',
    schema: { type: 'object', properties: { duration: { type: 'string' } } },
    async execute(context, params) {
      const fromParams = typeof params.duration === 'string' && params.duration !== '';
      const text = fromParams ? String(params.duration) : commandArgs(context.event).join('');
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);
      const level = (context.event.data as { userLevel?: UserLevel }).userLevel;
      if (!fromParams && level !== 'moderator' && level !== 'broadcaster') {
        return { ok: true };
      }

      if (!text) {
        const { endsAt } = await getCountdown(db);
        const left = endsAt ? Date.parse(endsAt) - Date.now() : 0;
        await reply(left > 0 ? `Countdown: ${formatDuration(left)} left.` : 'No countdown is set.');
        return { ok: true };
      }

      const ms = text.toLowerCase() === 'off' ? 0 : parseDuration(text);
      if (ms === null || ms < 0 || ms > 86_400_000) {
        await reply('Usage: !countdown <time up to 24h, like 10m> | off');
        return { ok: true };
      }
      await pushOverlay('screens', 'countdown.update', await setCountdown(db, ms));
      await reply(ms ? `Countdown set to ${formatDuration(ms)}.` : 'Countdown cleared.');
      return { ok: true };
    },
  });

  registerActionStep(manifest('subathon.control'), {
    type: 'subathon.control',
    schema: {
      type: 'object',
      properties: { command: { type: 'string' }, duration: { type: 'string' } },
    },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const fromParams = typeof params.command === 'string' && params.command !== '';
      const command = (fromParams ? String(params.command) : (args[0] ?? '')).toLowerCase();
      const time = fromParams ? String(params.duration ?? '') : args.slice(1).join('');
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);

      // The seeded trigger is moderator-only; this holds for a hand-made one too.
      const level = (context.event.data as { userLevel?: UserLevel }).userLevel;
      if (!fromParams && level !== 'moderator' && level !== 'broadcaster') {
        return { ok: true };
      }

      if (!command) {
        const { status, remainingMs } = subathonSnapshot(await getSubathon(db));
        await reply(
          status === 'idle' || status === 'finished'
            ? 'No subathon is running.'
            : `Subathon: ${formatDuration(remainingMs)} left${status === 'paused' ? ' (paused)' : ''}.`,
        );
        return { ok: true };
      }

      const parsed = parseSubathonArgs(command, time);
      if (!parsed) {
        await reply(USAGE);
        return { ok: true };
      }
      const result = await controlSubathon(db, parsed);
      if (result.error) {
        await reply(result.error);
        return { ok: true };
      }
      const snapshot = subathonSnapshot(result.clock);
      await pushOverlay('subathon', 'subathon.update', {
        ...snapshot,
        ...(result.addedMs
          ? { added: { seconds: Math.round(result.addedMs / 1000), name: '', kind: 'manual' } }
          : {}),
      });
      await reply(
        parsed.command === 'stop'
          ? 'Subathon stopped.'
          : `Subathon ${snapshot.status}: ${formatDuration(snapshot.remainingMs)} left.`,
      );
      return { ok: true };
    },
  });
}
