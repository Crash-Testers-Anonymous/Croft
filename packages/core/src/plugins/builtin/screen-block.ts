/** screen.block: a platform ban or timeout keeps that viewer off the screen games. */
import { pushOverlay } from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, manifest } from './shared.js';

export function registerScreenBlockSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('screen.block'), {
    type: 'screen.block',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const { platform, source, data } = context.event;
      const seconds = Number((data as { banDurationSeconds?: unknown }).banDurationSeconds);
      const until = seconds > 0 ? new Date(Date.now() + seconds * 1000) : null;
      await repo.blockViewer(db, platform, source.userId, until);
      await pushOverlay(publisher, 'avatars', 'avatar.remove', {
        id: `${platform}:${source.userId}`,
      });
      return { ok: true };
    },
  });
}
