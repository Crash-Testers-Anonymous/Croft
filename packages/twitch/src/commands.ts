/**
 * Consumes OutboundCommands core dispatches with target: 'twitch' (see
 * packages/core/src/plugins/dispatch.ts and packages/core/src/redis.ts).
 *
 * COMMANDS_CHANNEL/OutboundCommand are duplicated here rather than imported
 * from @streamtool/shared — per PR review, they've moved there canonically
 * on the YouTube connector's branch (PR #3), but that hasn't merged to main
 * yet, so shared doesn't export them here yet. Switch this to a shared
 * import once #3 lands; tracked, not forgotten.
 */
import type { ApiClient } from '@twurple/api';
import type { Redis } from 'ioredis';
import * as api from './api.js';
import type { TwitchChatClient } from './chat.js';

const COMMANDS_CHANNEL = 'streamtool:commands';

interface OutboundCommand {
  target: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface CommandDeps {
  broadcasterId: string;
  /** ID of the account acting as moderator for mod-scoped calls — the bot account, or the streamer if no bot is configured. */
  moderatorId: string;
  api: ApiClient;
  chat: TwitchChatClient | null;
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
  const { broadcasterId, moderatorId, api: apiClient, chat } = deps;

  switch (type) {
    case 'chat.send': {
      if (!chat) throw new Error('chat not connected');
      await chat.say(String(payload.text ?? ''));
      return;
    }
    case 'mod.timeout': {
      await api.timeoutUser(
        apiClient,
        broadcasterId,
        moderatorId,
        String(payload.userId),
        Number(payload.durationSeconds ?? 600),
        payload.reason ? String(payload.reason) : undefined,
      );
      return;
    }
    case 'mod.ban': {
      await api.banUser(
        apiClient,
        broadcasterId,
        moderatorId,
        String(payload.userId),
        payload.reason ? String(payload.reason) : undefined,
      );
      return;
    }
    case 'mod.unban': {
      await api.unbanUser(apiClient, broadcasterId, moderatorId, String(payload.userId));
      return;
    }
    case 'mod.delete_message': {
      await api.deleteMessage(
        apiClient,
        broadcasterId,
        moderatorId,
        payload.messageId ? String(payload.messageId) : undefined,
      );
      return;
    }
    case 'stream.update_info': {
      await api.updateChannelInfo(apiClient, broadcasterId, {
        title: payload.title ? String(payload.title) : undefined,
        gameId: payload.gameId ? String(payload.gameId) : undefined,
      });
      return;
    }
    case 'twitch.start_commercial': {
      await api.startCommercial(apiClient, broadcasterId, Number(payload.length ?? 30));
      return;
    }
    case 'twitch.shoutout': {
      await api.sendShoutout(
        apiClient,
        broadcasterId,
        String(payload.toBroadcasterId),
        moderatorId,
      );
      return;
    }
    case 'twitch.create_clip': {
      await api.createClip(apiClient, broadcasterId);
      return;
    }
    case 'twitch.prediction.create': {
      await api.createPrediction(
        apiClient,
        broadcasterId,
        String(payload.title),
        (payload.outcomes as string[]) ?? [],
        Number(payload.predictionWindowSeconds ?? 120),
      );
      return;
    }
    case 'twitch.prediction.resolve': {
      await api.resolvePrediction(
        apiClient,
        broadcasterId,
        String(payload.predictionId),
        payload.status as 'RESOLVED' | 'CANCELED' | 'LOCKED',
        payload.winningOutcomeId ? String(payload.winningOutcomeId) : undefined,
      );
      return;
    }
    case 'twitch.poll.create': {
      await api.createPoll(
        apiClient,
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
