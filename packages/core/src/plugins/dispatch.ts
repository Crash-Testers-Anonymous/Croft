/**
 * Dispatch-only action steps: core never talks to Twitch/YouTube/Discord/
 * OBS/etc APIs directly — it publishes an OutboundCommand and the owning
 * connector/integration service (once that phase is built) picks it up and
 * makes the actual API call. Until those services exist, the command still
 * publishes cleanly; nothing is listening yet, which is expected and not a
 * bug — see each step's target service in AGENT_PROMPTS.md.
 */
import type { ActionStep, ActionStepContext } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand } from '../redis.js';
import { registerActionStep } from './registry.js';

interface DispatchStepDef {
  type: string;
  target: string;
  description: string;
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
    type: 'osc.send',
    target: 'integrations',
    description: 'Send an OSC message to a configured target',
  },
  {
    type: 'discord.send',
    target: 'integrations',
    description: 'Post a message via Discord webhook/bot',
  },
  {
    type: 'websocket.client.send',
    target: 'integrations',
    description: 'Send through a configured generic WebSocket Client',
  },
  {
    type: 'mod.timeout',
    target: 'twitch',
    description: 'Timeout a user (platform-specific handling per connector)',
  },
  { type: 'mod.ban', target: 'twitch', description: 'Ban a user' },
  { type: 'mod.unban', target: 'twitch', description: 'Unban a user' },
  { type: 'mod.delete_message', target: 'twitch', description: 'Delete a chat message' },
  { type: 'stream.update_info', target: 'twitch', description: 'Update stream title/category' },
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
    type: 'overlay.trigger',
    target: 'overlays',
    description: 'Fire a named event to overlay WS clients',
  },
];

/** mod.timeout on YouTube has no native primitive — connector maps it to a timed ban, per Phase 4 spec. */
function makeDispatchStep(def: DispatchStepDef, publisher: Redis): ActionStep {
  return {
    type: def.type,
    schema: { type: 'object', properties: { target: { const: def.target } } },
    async execute(_context: ActionStepContext, params: Record<string, unknown>) {
      try {
        await publishCommand(publisher, { target: def.target, type: def.type, payload: params });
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
