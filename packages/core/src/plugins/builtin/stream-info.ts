/**
 * Stream-info builtin action steps: uptime, followage, account age, alerts toggle. Split out of
 * what used to be one 1,200+-line builtin.ts — see this directory's own index.ts for the split
 * rationale.
 */
import type { Platform } from '@streamtool/shared';
import { formatDuration } from '@streamtool/shared/format-duration';
import { YOUTUBE_TITLE_MAX } from '@streamtool/shared/youtube-title';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { pushStreamTitle } from '../../stream-title.js';
import { CONNECTOR_BY_PLATFORM } from '../platform-targets.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

export function registerStreamInfoSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  // The same title on every connected platform (STREAM-20). Without a title parameter the words
  // after the chat command are used.
  registerActionStep(manifest('stream.set_title'), {
    type: 'stream.set_title',
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        verticalTitle: { type: 'string' },
        game: { type: 'string' },
      },
    },
    async execute(context, params) {
      const given = typeof params.title === 'string' ? params.title : '';
      const title = (given || commandArgs(context.event).join(' ')).trim().slice(0, 140);
      if (!title) return { ok: false, error: 'no title given' };
      const vertical = typeof params.verticalTitle === 'string' ? params.verticalTitle : '';
      const typed = [...vertical.trim()];
      const verticalTitle = typed.slice(0, YOUTUBE_TITLE_MAX).join('').trim();
      const game = typeof params.game === 'string' ? params.game.trim().slice(0, 100) : '';
      const push = await pushStreamTitle(
        { db, publisher },
        { title, ...(verticalTitle ? { verticalTitle } : {}), ...(game ? { game } : {}) },
      );
      return push
        ? {
            ok: true,
            output: {
              updated: push.updated,
              ...(typed.length > YOUTUBE_TITLE_MAX
                ? { note: `the vertical title was cut to ${YOUTUBE_TITLE_MAX} characters` }
                : {}),
            },
          }
        : { ok: false, error: 'no connected platform to set the title on' };
    },
  });

  // Purely core-side — stream_sessions is populated by logging.ts's stream.online/offline
  // handling regardless of the chat/event logging opt-in (see its own doc comment), so this
  // works even with logging fully disabled. Unlike !followage/!accountage below, uptime needs no
  // per-platform API call at all.
  registerActionStep(manifest('stream.uptime'), {
    type: 'stream.uptime',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const startedAt = await repo.getOpenSessionStartedAt(db, context.event.platform);
      const message = startedAt
        ? `Live for ${formatDuration(Date.now() - startedAt.getTime())}.`
        : "Not currently live on this platform — or the stream just started and hasn't registered yet.";
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        message,
      );
      return { ok: true, output: { startedAt } };
    },
  });

  // Unlike every other builtin step, these two don't answer in chat themselves — only the
  // platform service (twitch, youtube) holds the OAuth token needed to actually call
  // Get Channel Followers / Get Users / channels.list, so this just forwards the caller's
  // identity (and an optional @mentioned target from chat args) as an OutboundCommand and lets
  // packages/twitch/src/commands.ts (or youtube's) look up the answer and reply directly.
  registerActionStep(manifest('stream.followage'), {
    type: 'stream.followage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      if (context.event.platform !== 'twitch') {
        await sendChatMessage(
          publisher,
          undefined,
          context.event,
          'Followage is only available on Twitch right now.',
        );
        return { ok: true };
      }
      const args = commandArgs(context.event);
      const targetUsername = args[0] ? args[0].replace(/^@/, '') : undefined;
      await publishCommand(publisher, {
        target: CONNECTOR_BY_PLATFORM.twitch!,
        type: 'twitch.followage',
        payload: {
          userId: context.event.source.userId,
          username: context.event.source.username,
          ...(targetUsername ? { targetUsername } : {}),
        },
      });
      return { ok: true };
    },
  });

  registerActionStep(manifest('stream.accountage'), {
    type: 'stream.accountage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const platform = context.event.platform;
      if (platform !== 'twitch' && platform !== 'youtube') {
        await sendChatMessage(
          publisher,
          undefined,
          context.event,
          'Account age is only available on Twitch and YouTube right now.',
        );
        return { ok: true };
      }
      const args = commandArgs(context.event);
      // YouTube's handler only supports checking your own account (see its own doc comment on
      // why resolving a mentioned username needs a costlier search.list call) — a target arg is
      // silently ignored there rather than erroring, same as Twitch falling back to the caller
      // when no target was typed.
      const targetUsername =
        platform === 'twitch' && args[0] ? args[0].replace(/^@/, '') : undefined;
      await publishCommand(publisher, {
        target: CONNECTOR_BY_PLATFORM[platform]!,
        type: platform === 'twitch' ? 'twitch.accountage' : 'youtube.accountage',
        payload: {
          userId: context.event.source.userId,
          username: context.event.source.username,
          ...(targetUsername ? { targetUsername } : {}),
        },
      });
      return { ok: true };
    },
  });

  // Mod-only (gated by the trigger's userLevel clause, not by this step). Toggles the alert-box
  // overlay's popups/FX on or off without disconnecting it — see packages/overlays/src's
  // alerts-gate.ts, which polls this same global 'alerts_enabled' variable.
  registerActionStep(manifest('alerts.toggle'), {
    type: 'alerts.toggle',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const mode = (commandArgs(context.event)[0] ?? '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        await sendChatMessage(publisher, undefined, context.event, 'Usage: !alerts on|off');
        return { ok: true };
      }
      await repo.setVariable(db, 'global', 'alerts_enabled', mode === 'on');
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `Alerts & FX are now ${mode === 'on' ? 'enabled' : 'disabled'}.`,
      );
      return { ok: true, output: { enabled: mode === 'on' } };
    },
  });
}
