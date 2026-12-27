/**
 * screen.block: a platform ban or timeout keeps that viewer off the screen games, and an unban
 * lets them back.
 */
import { SCREEN_GAMES, type StreamEvent } from '@streamtool/shared';
import { pushOverlay } from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, manifest } from './shared.js';

/** For a timeout that arrives without a usable time. Never permanent. */
const DEFAULT_TIMEOUT_SECONDS = 600;

/**
 * Twitch chat sends `durationSeconds`, Twitch EventSub `endsAt`, YouTube `banDurationSeconds`
 * (as a string). Null means a permanent ban.
 */
export function blockUntil(event: Pick<StreamEvent, 'type' | 'data'>, now = Date.now()) {
  const data = event.data as {
    durationSeconds?: unknown;
    banDurationSeconds?: unknown;
    endsAt?: unknown;
    banType?: unknown;
  };
  const seconds = Number(data.durationSeconds ?? data.banDurationSeconds);
  if (seconds > 0) return new Date(now + seconds * 1000);
  const ends = typeof data.endsAt === 'string' ? Date.parse(data.endsAt) : Number.NaN;
  if (Number.isFinite(ends)) return new Date(ends);
  const temporary = event.type === 'timeout' || data.banType === 'temporary';
  return temporary ? new Date(now + DEFAULT_TIMEOUT_SECONDS * 1000) : null;
}

export function registerScreenBlockSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('screen.block'), {
    type: 'screen.block',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const games = await Promise.all(SCREEN_GAMES.map((g) => repo.getScreenSettings(db, g)));
      if (!games.some((g) => g.enabled)) return { ok: true };
      const { platform, source, type } = context.event;
      if (type === 'unban') {
        await repo.liftPlatformBlock(db, platform, source);
        return { ok: true };
      }
      await repo.blockViewer(db, platform, source, blockUntil(context.event));
      await pushOverlay(publisher, 'avatars', 'avatar.remove', {
        id: `${platform}:${source.userId}`,
      });
      return { ok: true };
    },
  });
}
