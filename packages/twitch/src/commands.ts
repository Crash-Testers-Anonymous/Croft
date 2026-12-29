/**
 * Consumes OutboundCommands core dispatches with target: 'twitch' (see
 * packages/core/src/plugins/dispatch.ts and packages/core/src/redis.ts).
 * COMMANDS_CHANNEL/OutboundCommand now come from @streamtool/shared —
 * canonicalized there by PR #3, which has merged to main.
 */
import { type Database, finishTitleResult } from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  createLogger,
  formatDuration,
  type OutboundCommand,
  publishRunReport,
  runGameOp,
} from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import type { Redis } from 'ioredis';
import * as api from './api.js';
import type { TwitchChatClient } from './chat.js';
import type { GuestChannels } from './guests.js';

const log = createLogger('twitch');

// Re-checked (rather than trusted from connect-time) because mod status can change while this
// service is running — a streamer can /mod or /unmod the bot without reconnecting it. Cached
// briefly so a burst of mod actions doesn't hit the moderation API once per command.
const MOD_STATUS_CACHE_TTL_MS = 60_000;
const modStatusCache = new Map<string, { isMod: boolean; checkedAt: number }>();

async function isModerator(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
): Promise<boolean> {
  if (moderatorId === broadcasterId) return true; // streamer is always a mod of their own channel
  const cacheKey = `${broadcasterId}:${moderatorId}`;
  const cached = modStatusCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < MOD_STATUS_CACHE_TTL_MS) return cached.isMod;
  let isMod: boolean;
  try {
    isMod = await api.moderation.checkUserMod(broadcasterId, moderatorId);
  } catch (err) {
    log.error('failed to check bot moderator status — treating as not-a-mod', { error: err });
    isMod = false;
  }
  modStatusCache.set(cacheKey, { isMod, checkedAt: Date.now() });
  return isMod;
}

export interface CommandDeps {
  db?: Database;
  broadcasterId: string;
  /** ID of the account acting as moderator for mod-scoped calls — the bot account, or the streamer if no bot is configured. */
  moderatorId: string;
  api: ApiClient;
  chat: TwitchChatClient | null;
  /** For run-history failure reports and the clip announcement. */
  publisher?: Pick<Redis, 'publish'>;
  /** Guest streamers of game effects; absent in tests that do not need them. */
  guests?: GuestChannels;
  redis?: Redis;
  /** What the streamer's token was really granted. */
  hasScope?: (scope: string) => boolean;
}

/** Shared by twitch.followage/twitch.accountage — payload always carries the caller's own
 * userId/username (core doesn't have a Twitch username→id lookup, so it can't resolve a
 * "!followage <otheruser>" mention itself); an optional targetUsername resolves someone else via
 * Helix here instead. Returns null (having already replied in chat) when a requested username
 * doesn't exist. */
async function resolveTarget(
  apiClient: ApiClient,
  chat: TwitchChatClient,
  payload: Record<string, unknown>,
): Promise<{ id: string; label: string } | null> {
  const requestedUsername = payload.targetUsername ? String(payload.targetUsername) : undefined;
  if (!requestedUsername) {
    return { id: String(payload.userId), label: String(payload.username) };
  }
  const user = await apiClient.users.getUserByName(requestedUsername);
  if (!user) {
    await chat.say(`No Twitch user named ${requestedUsername}.`);
    return null;
  }
  return { id: user.id, label: user.displayName };
}

const CLIP_POLL_MS = 3000;
const CLIP_POLL_ATTEMPTS = 6;

/** Twitch makes a clip after the request returns, and sometimes not at all: post the link to
 * Discord only once the clip exists. */
export async function announceClip(
  apiClient: ApiClient,
  publisher: Pick<Redis, 'publish'>,
  clipId: string,
  announce: Record<string, unknown>,
  payload: Record<string, unknown>,
  wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  for (let attempt = 0; attempt < CLIP_POLL_ATTEMPTS; attempt++) {
    await wait(CLIP_POLL_MS);
    const clip = await apiClient.clips.getClipById(clipId);
    if (!clip) continue;
    const { message, ...where } = announce;
    await publisher.publish(
      COMMANDS_CHANNEL,
      JSON.stringify({
        target: 'integrations',
        type: 'discord.send',
        payload: {
          ...where,
          message: `${String(message ?? '')}\n${clip.url}`.trim(),
          _runId: payload._runId,
          _part: 'Discord post',
        },
      }),
    );
    return;
  }
  throw new Error('Twitch never finished the clip, so nothing was posted to Discord');
}

export function subscribeToCommands(subscriber: Redis, deps: CommandDeps): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to commands channel', { error: err });
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    let command: OutboundCommand;
    try {
      const parsed = JSON.parse(message);
      // JSON.parse succeeds on valid-but-non-object payloads (`"null"`, `"42"`,
      // `"[]"`) — reading `.target` off those would throw synchronously inside
      // this event handler, outside any try/catch, crashing the process.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      command = parsed;
    } catch {
      return;
    }
    if (command.target !== 'twitch') return;
    void handleCommand(command, deps).catch((err) => {
      log.error('command failed', { commandType: command.type, error: err });
      if (!deps.publisher) return;
      const part = String(command.payload._part ?? command.type);
      publishRunReport(deps.publisher, command.payload, part, String(err.message ?? err)).catch(
        (reportError) => log.error('failed to report a command failure', { error: reportError }),
      );
    });
  });
}

export async function handleCommand(command: OutboundCommand, deps: CommandDeps): Promise<void> {
  const { payload, type } = command;
  const { broadcasterId, moderatorId, api: apiClient, chat } = deps;

  switch (type) {
    case 'chat.send': {
      if (!chat) throw new Error('chat not connected');
      await chat.say(String(payload.message ?? ''));
      return;
    }
    case 'mod.timeout': {
      if (!(await isModerator(apiClient, broadcasterId, moderatorId))) {
        log.warn('skipping mod.timeout — bot account is not a moderator on this channel');
        return;
      }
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
      if (!(await isModerator(apiClient, broadcasterId, moderatorId))) {
        log.warn('skipping mod.ban — bot account is not a moderator on this channel');
        return;
      }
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
      if (!(await isModerator(apiClient, broadcasterId, moderatorId))) {
        log.warn('skipping mod.unban — bot account is not a moderator on this channel');
        return;
      }
      await api.unbanUser(apiClient, broadcasterId, moderatorId, String(payload.userId));
      return;
    }
    case 'mod.delete_message': {
      // Twurple/Helix treat an omitted messageId as "clear all chat" — never
      // forward a missing/falsy id, or a malformed command silently purges
      // the entire channel's chat history instead of failing loudly.
      if (!payload.messageId) throw new Error('mod.delete_message requires payload.messageId');
      if (!(await isModerator(apiClient, broadcasterId, moderatorId))) {
        log.warn('skipping mod.delete_message — bot account is not a moderator on this channel');
        return;
      }
      await api.deleteMessage(apiClient, broadcasterId, moderatorId, String(payload.messageId));
      return;
    }
    case 'stream.update_info': {
      const update = {
        title: payload.title ? String(payload.title).slice(0, 140) : undefined,
        gameId: payload.gameId ? String(payload.gameId) : undefined,
      };
      // batchId: a title push from the dashboard, which waits to hear how it went.
      if (!payload.batchId || !deps.db) {
        await api.updateChannelInfo(apiClient, broadcasterId, update);
        return;
      }
      try {
        const game = payload.game ? String(payload.game) : '';
        const found = game ? await api.findGame(apiClient, game) : null;
        if (found && 'id' in found) update.gameId = found.id;
        // A game Twitch does not know must not hold back the title.
        await api.updateChannelInfo(apiClient, broadcasterId, update);
        const unknown =
          found && 'close' in found
            ? `The title is set, the game is not: Twitch has no "${game}".${
                found.close.length ? ` Did you mean ${found.close.join(', ')}?` : ''
              }`
            : null;
        await finishTitleResult(
          deps.db,
          String(payload.batchId),
          'twitch',
          unknown
            ? { status: 'failed', detail: unknown }
            : { status: 'ok', ...(game ? { detail: `Game: ${game}` } : {}) },
        );
      } catch (err) {
        await finishTitleResult(deps.db, String(payload.batchId), 'twitch', {
          status: 'failed',
          detail: (err as Error).message,
        });
      }
      return;
    }
    case 'twitch.start_commercial': {
      await api.startCommercial(apiClient, broadcasterId, Number(payload.length ?? 30));
      return;
    }
    case 'twitch.shoutout': {
      if (!(await isModerator(apiClient, broadcasterId, moderatorId))) {
        log.warn('skipping twitch.shoutout — bot account is not a moderator on this channel');
        return;
      }
      await api.sendShoutout(
        apiClient,
        broadcasterId,
        String(payload.toBroadcasterId),
        moderatorId,
      );
      return;
    }
    case 'twitch.create_clip': {
      const clip = await api.createClip(apiClient, broadcasterId);
      if (payload.announce && deps.publisher) {
        await announceClip(
          apiClient,
          deps.publisher,
          clip.id,
          payload.announce as Record<string, unknown>,
          payload,
        );
      }
      return;
    }
    case 'twitch.marker': {
      // Twitch only accepts a marker while the channel is live; its error goes to the history.
      await apiClient.streams.createStreamMarker(
        broadcasterId,
        String(payload.description ?? '').slice(0, 140) || undefined,
      );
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
    case 'twitch.followage': {
      if (!chat) throw new Error('chat not connected');
      const target = await resolveTarget(apiClient, chat, payload);
      if (!target) return; // resolveTarget already replied — unknown username
      let followDate: Date | null;
      try {
        followDate = await api.getFollowDate(apiClient, broadcasterId, moderatorId, target.id);
      } catch (err) {
        // Most likely cause: the connected account's token predates moderator:read:followers
        // being added to TWITCH_SCOPES — it needs reconnecting via the Platforms page for this
        // to work. Replying (rather than silently dropping, like an uncaught throw here would)
        // matters because the alternative is a viewer typing !followage and the bot saying
        // nothing at all, with no visible sign anything went wrong.
        log.error('twitch.followage: getFollowDate failed', { error: err });
        await chat.say("Couldn't check followage right now — try again in a bit.");
        return;
      }
      await chat.say(
        followDate
          ? `${target.label} has followed for ${formatDuration(Date.now() - followDate.getTime())}.`
          : `${target.label} is not following.`,
      );
      return;
    }
    case 'twitch.accountage': {
      if (!chat) throw new Error('chat not connected');
      const target = await resolveTarget(apiClient, chat, payload);
      if (!target) return;
      let created: Date | null;
      try {
        created = await api.getUserCreationDate(apiClient, target.id);
      } catch (err) {
        log.error('twitch.accountage: getUserCreationDate failed', { error: err });
        await chat.say("Couldn't check account age right now — try again in a bit.");
        return;
      }
      await chat.say(
        created
          ? `${target.label}'s account is ${formatDuration(Date.now() - created.getTime())} old.`
          : `Could not look up ${target.label}'s account.`,
      );
      return;
    }
    // Game effects: fulfil or give back a channel point redemption. Reports back, see game-ops.ts.
    case 'twitch.redemption.update': {
      if (!deps.redis) return;
      const allowed = deps.hasScope?.('channel:manage:redemptions') ?? true;
      await runGameOp(deps.redis, String(payload.opId), 'twitch', async () =>
        allowed
          ? api.settleRedemption(
              apiClient,
              broadcasterId,
              String(payload.rewardId),
              String(payload.redemptionId),
              payload.status === 'FULFILLED' ? 'FULFILLED' : 'CANCELED',
            )
          : { ok: false, error: 'no permission' },
      );
      return;
    }
    // Only ever into the chat of a guest of the running session.
    case 'guest.chat.send': {
      await deps.guests?.say(Number(payload.guestId), String(payload.message ?? '').slice(0, 450));
      return;
    }
    default:
    // Not ours — dispatch.ts fans a shared set of dispatch step types out to
    // several targets; unmatched types here simply aren't Twitch commands.
  }
}
