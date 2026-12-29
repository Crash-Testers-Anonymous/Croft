/**
 * Dispatch-only action steps: core never talks to Twitch/YouTube/Discord/
 * OBS/etc APIs directly — it publishes an OutboundCommand and the owning
 * connector/integration service picks it up and makes the actual API call.
 * The target service for each step is declared in
 * `packages/core/src/plugins/builtin/platform-targets.ts`.
 */
import type { ActionStep, ActionStepContext, Platform } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand } from '../redis.js';
import { moderationConnector } from './platform-targets.js';
import { registerActionStep } from './registry.js';

/**
 * Steps that exist on more than one platform connector (moderation,
 * stream info) must route to whichever connector owns the triggering
 * event, not a fixed platform. `target` on those defs is only the
 * fallback used when neither an explicit `params.platform` nor
 * `context.event.platform` resolves via moderationConnector.
 */
interface DispatchStepDef {
  type: string;
  target: string;
  description: string;
  /** True for steps implemented by more than one platform connector. */
  dynamicTarget?: boolean;
}

const DISPATCH_STEPS: DispatchStepDef[] = [
  {
    type: 'obs.command',
    target: 'integrations',
    description: 'OBS WebSocket command (scene/source/stream control)',
  },
  {
    type: 'vtubestudio.command',
    target: 'integrations',
    description: 'VTube Studio command (hotkey/model/param)',
  },
  {
    type: 'voicemod.command',
    target: 'integrations',
    description: 'Voicemod command (select/unload voice, toggle changer, soundboard trigger)',
  },
  {
    type: 'soundboard.play',
    target: 'integrations',
    description: 'Play a sound of the Soundboard app (payload.sound: its id)',
  },
  {
    type: 'soundboard.stop',
    target: 'integrations',
    description: 'Stop all sounds of the Soundboard app',
  },
  {
    type: 'soundboard.mute',
    target: 'integrations',
    description: 'Mute the Soundboard app (payload.muted; without it: switch)',
  },
  {
    type: 'minecraft.command',
    target: 'integrations',
    description: 'Run a raw command on a Minecraft server via RCON',
  },
  {
    type: 'osc.send',
    target: 'integrations',
    description: 'Send an OSC message to a configured target',
  },
  {
    type: 'liveprofessor.command',
    target: 'integrations',
    description:
      'Audioström LiveProfessor command — global snapshot/view set/cue recall, selected-plugin bypass',
  },
  {
    type: 'x32.command',
    target: 'integrations',
    description:
      'Behringer/Midas X32 command (payload.mixer selects which configured console) — channel/main mute/fader, scene/cue/snippet recall',
  },
  {
    type: 'discord.send',
    target: 'integrations',
    description:
      'Post a Discord message — via webhook (payload.webhook), a purpose-mapped channel (payload.purpose), or an explicit channelId; the latter two send bot-authenticated instead of via webhook',
  },
  {
    type: 'websocket.client.send',
    target: 'integrations',
    description: 'Send through a configured generic WebSocket Client',
  },
  {
    type: 'mod.timeout',
    target: 'twitch',
    dynamicTarget: true,
    description:
      'Timeout a user (platform-specific handling per connector — e.g. YouTube maps this to a timed ban)',
  },
  { type: 'mod.ban', target: 'twitch', dynamicTarget: true, description: 'Ban a user' },
  { type: 'mod.unban', target: 'twitch', dynamicTarget: true, description: 'Unban a user' },
  {
    type: 'mod.delete_message',
    target: 'twitch',
    dynamicTarget: true,
    description: 'Delete a chat message',
  },
  {
    type: 'stream.update_info',
    target: 'twitch',
    dynamicTarget: true,
    description: 'Update stream title/category',
  },
  { type: 'twitch.start_commercial', target: 'twitch', description: 'Start an ad break' },
  { type: 'twitch.shoutout', target: 'twitch', description: 'Send a Twitch Shoutout' },
  { type: 'twitch.create_clip', target: 'twitch', description: 'Create a clip of the last ~30s' },
  { type: 'twitch.prediction.create', target: 'twitch', description: 'Create a Twitch Prediction' },
  {
    type: 'twitch.prediction.resolve',
    target: 'twitch',
    description: 'Lock/resolve a Twitch Prediction',
  },
  { type: 'twitch.poll.create', target: 'twitch', description: 'Create a Twitch Poll' },
  {
    type: 'ollama.prompt',
    target: 'ai',
    description: 'Send a prompt to a persona, await generated text',
  },
  { type: 'tts.speak', target: 'tts', description: 'Queue text for TTS playback' },
  { type: 'sfx.play', target: 'tts', description: 'Queue an SFX file for playback' },
  {
    type: 'media.play',
    target: 'tts',
    description: 'Fetch a YouTube URL via yt-dlp and queue it for playback',
  },
  {
    type: 'queue.skip',
    target: 'tts',
    description: 'Skip whatever is currently playing (TTS line, SFX, or song)',
  },
  {
    type: 'overlay.trigger',
    target: 'overlays',
    description: 'Fire a named event to overlay WS clients',
  },
  {
    type: 'obs.raw',
    target: 'integrations',
    description: 'Any OBS WebSocket request (only the owner can add this step)',
  },
  { type: 'twitch.marker', target: 'twitch', description: 'Set a Twitch stream marker' },
  {
    type: 'rcon.command',
    target: 'integrations',
    description:
      'Run a raw command on another game server via RCON (payload.server, payload.command)',
  },
  { type: 'bluesky.post', target: 'integrations', description: 'Post a message to Bluesky' },
  { type: 'mastodon.post', target: 'integrations', description: 'Post a message to Mastodon' },
];

function makeDispatchStep(def: DispatchStepDef, publisher: Redis): ActionStep {
  return {
    type: def.type,
    schema: { type: 'object', properties: { target: { const: def.target } } },
    async execute(context: ActionStepContext, params: Record<string, unknown>) {
      let target: string;
      if (def.dynamicTarget) {
        const resolved =
          moderationConnector(params.platform as Platform) ??
          moderationConnector(context.event.platform);
        if (!resolved) {
          // Fail closed rather than falling back to def.target (a fixed
          // platform, e.g. 'twitch') — that fallback is exactly the bug this
          // dynamic-target routing replaced: a moderation command triggered
          // by an event on an unmapped platform (e.g. a timer trigger with
          // no explicit params.platform) would otherwise silently dispatch
          // to the wrong connector instead of surfacing the gap.
          return {
            ok: false,
            error: `no connector target for platform "${context.event.platform}"`,
          };
        }
        target = resolved;
      } else {
        target = def.target;
      }
      try {
        // Who caused it, so that a viewer removed from everything is not spoken either.
        const { platform, source } = context.event;
        const from = { platform, userId: source.userId, username: source.username };
        await publishCommand(publisher, {
          target,
          type: def.type,
          payload: target === 'tts' ? { ...params, from } : params,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export function registerDispatchSteps(publisher: Redis): void {
  for (const def of DISPATCH_STEPS) {
    registerActionStep(
      {
        name: def.type,
        type: 'action-step',
        version: '0.1.0',
        entry: 'builtin',
        configSchema: undefined,
      },
      makeDispatchStep(def, publisher),
    );
  }
}
