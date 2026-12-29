/**
 * Song request/skip builtin action steps. Split out of what used to be one 1,200+-line
 * builtin.ts — see this directory's own index.ts for the split rationale.
 */
import { isValidYoutubeUrl } from '@streamtool/shared/youtube-url';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

export function registerMediaSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  // !songrequest — queues into repo.songRequests (for streamer-side tracking/history) AND
  // dispatches the same media.play OutboundCommand the rest of the system already uses (see
  // packages/tts/src/playback.ts's resolveMedia): TTS plays the actual audio through its one
  // sequenced queue so a song never overlaps a TTS line or SFX, while that same handler also
  // fires the visual trigger at the media-request overlay. One playback mechanism, not two —
  // this just gives it a chat-typed front door alongside the public-api one it already had.
  registerActionStep(manifest('song.request'), {
    type: 'song.request',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);

      const query = args.join(' ').trim();
      if (!query) {
        await reply('Usage: !songrequest <YouTube URL>');
        return { ok: true };
      }
      if (!isValidYoutubeUrl(query)) {
        await reply("That doesn't look like a YouTube URL.");
        return { ok: true };
      }

      const result = await repo.addSongRequest(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        query,
        0, // free for now — a per-request point cost would need a dashboard setting to configure it
      );
      if (!result.ok) {
        await reply(result.error ?? 'Could not add that to the queue.');
        return { ok: true };
      }

      await publishCommand(publisher, {
        target: 'tts',
        type: 'media.play',
        payload: {
          url: query,
          songRequestId: result.id,
          from: { platform: context.event.platform, userId: context.event.source.userId },
        },
      });
      await reply(`Queued! You're #${result.position} in the song queue.`);
      return { ok: true, output: { position: result.position } };
    },
  });

  // Mod-scoped by whoever wires up the trigger (this step itself doesn't check userLevel, same
  // as every other mod-intent step in this file) — skips whatever's currently playing on the
  // shared TTS/SFX/media queue. Not part of STARTER_COMMANDS' auto-seed since every starter
  // there defaults to everyone-permission and a skip command shouldn't.
  registerActionStep(manifest('song.skip'), {
    type: 'song.skip',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      await publishCommand(publisher, { target: 'tts', type: 'queue.skip', payload: {} });
      await sendChatMessage(publisher, undefined, context.event, 'Skipped.');
      return { ok: true };
    },
  });
}
