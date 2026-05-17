/**
 * Consumes OutboundCommands core dispatches with target: 'twitch' (see
 * packages/core/src/plugins/dispatch.ts and packages/core/src/redis.ts —
 * COMMANDS_CHANNEL's value is duplicated here rather than importing
 * @streamtool/core, since core depends on nothing Twitch-specific by design).
 */
import type { Redis } from 'ioredis';
import * as api from './api.js';
import type { TwitchApiClient } from './auth.js';
import type { ChatRateLimiter } from './ratelimiter.js';

const COMMANDS_CHANNEL = 'streamtool:commands';

interface OutboundCommand {
  target: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface CommandDeps {
  broadcasterId: string;
  /** Streamer's own token — required for predictions/polls/clips/commercial/channel info (broadcaster-scoped). */
  streamerApi: TwitchApiClient | null;
  /** Bot (or streamer, if no separate bot account configured) — used for moderation + shoutouts (moderator-scoped). */
  modApi: TwitchApiClient | null;
  rateLimiter: ChatRateLimiter | null;
}

export function subscribeToCommands(subscriber: Redis, deps: CommandDeps): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error('[twitch] failed to subscribe to commands channel:', err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    let command: OutboundCommand;
    try {
      command = JSON.parse(message);
    } catch {
      return;
    }
    if (command.target !== 'twitch') return;
    void handleCommand(command, deps).catch((err) =>
      console.error(`[twitch] command ${command.type} failed:`, err),
    );
  });
}

async function handleCommand(command: OutboundCommand, deps: CommandDeps): Promise<void> {
  const { payload, type } = command;
  const { broadcasterId, streamerApi, modApi, rateLimiter } = deps;

  switch (type) {
    case 'chat.send': {
      if (!rateLimiter) throw new Error('chat not connected');
      rateLimiter.enqueue(String(payload.text ?? ''));
      return;
    }
    case 'mod.timeout': {
      if (!modApi) throw new Error('no moderator-capable account configured');
      await api.timeoutUser(
        modApi,
        broadcasterId,
        String(payload.userId),
        Number(payload.durationSeconds ?? 600),
        payload.reason ? String(payload.reason) : undefined,
      );
      return;
    }
    case 'mod.ban': {
      if (!modApi) throw new Error('no moderator-capable account configured');
      await api.banUser(
        modApi,
        broadcasterId,
        String(payload.userId),
        payload.reason ? String(payload.reason) : undefined,
      );
      return;
    }
    case 'mod.unban': {
      if (!modApi) throw new Error('no moderator-capable account configured');
      await api.unbanUser(modApi, broadcasterId, String(payload.userId));
      return;
    }
    case 'mod.delete_message': {
      if (!modApi) throw new Error('no moderator-capable account configured');
      await api.deleteMessage(
        modApi,
        broadcasterId,
        payload.messageId ? String(payload.messageId) : undefined,
      );
      return;
    }
    case 'stream.update_info': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.updateChannelInfo(streamerApi, broadcasterId, {
        title: payload.title ? String(payload.title) : undefined,
        gameId: payload.gameId ? String(payload.gameId) : undefined,
      });
      return;
    }
    case 'twitch.start_commercial': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.startCommercial(streamerApi, broadcasterId, Number(payload.length ?? 30));
      return;
    }
    case 'twitch.shoutout': {
      if (!modApi) throw new Error('no moderator-capable account configured');
      await api.sendShoutout(modApi, broadcasterId, String(payload.toBroadcasterId));
      return;
    }
    case 'twitch.create_clip': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.createClip(streamerApi, broadcasterId);
      return;
    }
    case 'twitch.prediction.create': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.createPrediction(
        streamerApi,
        broadcasterId,
        String(payload.title),
        (payload.outcomes as string[]) ?? [],
        Number(payload.predictionWindowSeconds ?? 120),
      );
      return;
    }
    case 'twitch.prediction.resolve': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.resolvePrediction(
        streamerApi,
        broadcasterId,
        String(payload.predictionId),
        payload.status as 'RESOLVED' | 'CANCELED' | 'LOCKED',
        payload.winningOutcomeId ? String(payload.winningOutcomeId) : undefined,
      );
      return;
    }
    case 'twitch.poll.create': {
      if (!streamerApi) throw new Error('streamer account not connected');
      await api.createPoll(
        streamerApi,
        broadcasterId,
        String(payload.title),
        (payload.choices as string[]) ?? [],
        Number(payload.durationSeconds ?? 120),
      );
      return;
    }
    default:
    // Not ours — dispatch.ts fans a shared set of dispatch step types out to
    // several targets; unmatched types here simply aren't Twitch commands.
  }
}
