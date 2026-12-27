/** `!song`: says what the overlays service last recorded as playing. */
import { nowPlayingConfig, nowPlayingState } from '@streamtool/db';
import type { Track } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { registerActionStep } from '../registry.js';
import { reply } from './reply.js';
import { type BuiltinStepDeps, manifest } from './shared.js';

export function registerNowPlayingSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('song.current'), {
    type: 'song.current',
    schema: { type: 'object', properties: {} },
    async execute({ event }) {
      const [row] = await db.select().from(nowPlayingState).where(eq(nowPlayingState.id, 1));
      const track =
        row && row.expiresAt.getTime() > Date.now() ? (row.track as unknown as Track) : null;
      if (!track) {
        // Silent until now-playing has been set up, so the starter command is safe to add.
        const [config] = await db.select().from(nowPlayingConfig).where(eq(nowPlayingConfig.id, 1));
        if (config) await reply(publisher, event, 'Nothing is playing right now.');
        return { ok: true };
      }
      const by = track.artist ? ` by ${track.artist}` : '';
      await reply(publisher, event, `Now playing: ${track.title}${by}`);
      return { ok: true };
    },
  });
}
