/**
 * Twitch Chat via @twurple/chat's ChatClient, per PR review — replaces
 * hand-rolled IRC-over-WebSocket parsing with a maintained client that
 * already handles PRIVMSG/CLEARCHAT/CLEARMSG/JOIN/PART and has its own
 * built-in outbound rate limiting (see connector.ts's isAlwaysMod/botLevel
 * wiring — ratelimiter.ts is gone, Twurple owns this now).
 */
import { createLogger, type StreamEvent, type UserLevel } from '@streamtool/shared';
import type { AuthProvider } from '@twurple/auth';
import { ChatClient, type TwitchBotLevel } from '@twurple/chat';
import type { Redis } from 'ioredis';
import { publishEvent } from './redis.js';

const log = createLogger('twitch');
const COMMAND_PREFIX = '!';
// Twitch puts "@parent " in front of a reply's text, which would hide this command. Only this one
// is unwrapped, so no other reply starts behaving as a command.
const HIGHLIGHT_REPLY = /^@\S+\s+(?=!highlight(?:\s|$))/i;

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

export interface ChatClientOptions {
  authProvider: AuthProvider;
  channelLogin: string;
  publisher: Redis;
  /** True once we know the chat account is modded in the channel — raises Twitch's own rate limit. */
  isAlwaysMod?: boolean;
  botLevel?: TwitchBotLevel;
}

export class TwitchChatClient {
  private readonly client: ChatClient;
  private readonly channelLogin: string;
  private readonly publisher: Redis;

  constructor(options: ChatClientOptions) {
    this.channelLogin = options.channelLogin.toLowerCase();
    this.publisher = options.publisher;
    this.client = new ChatClient({
      authProvider: options.authProvider,
      authIntents: ['chat'],
      channels: [this.channelLogin],
      requestMembershipEvents: true,
      isAlwaysMod: options.isAlwaysMod ?? false,
      botLevel: options.botLevel ?? 'none',
    });

    this.client.onConnect(() => log.info('chat: IRC connection established'));
    this.client.onDisconnect((manually, reason) =>
      log.warn('chat: IRC disconnected', { manually, reason: reason?.message }),
    );
    this.client.onJoinFailure((channel, reason) =>
      log.error('chat: failed to join channel', { channel, reason }),
    );
    this.client.onAuthenticationFailure((text, retryCount) =>
      log.error('chat: authentication failure', { text, retryCount }),
    );
    this.client.onMessage((_channel, user, text, msg) =>
      this.handleMessage(user, text, msg).catch((err) =>
        log.error('chat: failed to handle message', { error: err }),
      ),
    );
    this.client.onTimeout((_channel, user, durationSeconds, msg) =>
      this.publish({
        platform: 'twitch',
        type: 'timeout',
        source: { userId: msg.targetUserId ?? '', username: user, displayName: user },
        data: { durationSeconds },
        raw: msg,
      }).catch((err) => log.error('chat: failed to publish timeout event', { error: err })),
    );
    this.client.onBan((_channel, user, msg) =>
      this.publish({
        platform: 'twitch',
        type: 'ban',
        source: { userId: msg.targetUserId ?? '', username: user, displayName: user },
        data: {},
        raw: msg,
      }).catch((err) => log.error('chat: failed to publish ban event', { error: err })),
    );
    this.client.onMessageRemove((_channel, messageId, msg) =>
      this.publish({
        platform: 'twitch',
        type: 'message.delete',
        source: { userId: '', username: msg.userName, displayName: msg.userName },
        data: { messageId },
        raw: msg,
      }).catch((err) => log.error('chat: failed to publish message.delete event', { error: err })),
    );
    this.client.onChatClear((_channel, msg) =>
      this.publish({
        platform: 'twitch',
        type: 'chat.clear',
        source: { userId: '', username: this.channelLogin, displayName: this.channelLogin },
        data: {},
        raw: msg,
      }).catch((err) => log.error('chat: failed to publish chat.clear event', { error: err })),
    );
    this.client.onJoin((_channel, user) =>
      this.publish({
        platform: 'twitch',
        type: 'viewer.join',
        source: { userId: '', username: user, displayName: user },
        data: {},
      }).catch((err) => log.error('chat: failed to publish viewer.join event', { error: err })),
    );
    this.client.onPart((_channel, user) =>
      this.publish({
        platform: 'twitch',
        type: 'viewer.leave',
        source: { userId: '', username: user, displayName: user },
        data: {},
      }).catch((err) => log.error('chat: failed to publish viewer.leave event', { error: err })),
    );
  }

  connect(): void {
    this.client.connect();
  }

  disconnect(): void {
    this.client.quit();
  }

  /** Say a message as the connected account — Twurple's own rate limiter applies. */
  async say(text: string): Promise<void> {
    await this.client.say(this.channelLogin, text);
  }

  private async publish(draft: Draft): Promise<void> {
    await publishEvent(this.publisher, draft);
  }

  // biome-ignore lint/suspicious/noExplicitAny: @twurple/chat's ChatMessage type, kept loose to avoid re-exporting it
  private async handleMessage(user: string, text: string, msg: any): Promise<void> {
    const draft = chatDraft(user, text, msg);
    if (draft.type === 'chat.command') {
      log.info('chat: command received', { command: String(draft.data.command), username: user });
    }
    await this.publish(draft);
  }
}

/** In a Shared Chat every message also shows up in the other channels. A copy has its writer's
 * channel in `source-room-id`, which then differs from `room-id`; in the channel it was written in
 * the two are equal, and outside a Shared Chat the tag is missing (dev.twitch.tv/docs/chat/irc). */
function sharedChatOrigin(msg: { tags?: Map<string, string> }): {
  copiedFromRoom?: string;
  sourceMessageId?: string;
} {
  const from = msg.tags?.get('source-room-id');
  if (!from || from === msg.tags?.get('room-id')) return {};
  return { copiedFromRoom: from, sourceMessageId: msg.tags?.get('source-id') };
}

/** One chat message as an event. Also used for guests' chats. */
// biome-ignore lint/suspicious/noExplicitAny: same looseness as handleMessage's msg param
export function chatDraft(user: string, text: string, msg: any): Draft {
  const source = {
    userId: msg.userInfo?.userId ?? '',
    username: user,
    displayName: msg.userInfo?.displayName ?? user,
  };
  const replyCommand = msg.isReply && HIGHLIGHT_REPLY.test(text);
  const commandText = replyCommand ? text.replace(HIGHLIGHT_REPLY, '') : text;
  const isCommand = commandText.startsWith(COMMAND_PREFIX);
  const [commandName, ...args] = isCommand
    ? commandText.slice(COMMAND_PREFIX.length).split(' ')
    : [];
  const parent = replyCommand
    ? {
        parentMessageId: msg.parentMessageId,
        parentMessageText: msg.parentMessageText,
        parentUserId: msg.parentMessageUserId,
        parentUserName: msg.parentMessageUserName,
        parentDisplayName: msg.parentMessageUserDisplayName,
      }
    : {};
  const userLevel = resolveUserLevel(msg.userInfo);
  const shared = sharedChatOrigin(msg);
  return {
    platform: 'twitch',
    type: isCommand ? 'chat.command' : 'chat.message',
    source,
    data: isCommand
      ? {
          command: commandName,
          args,
          rawText: commandText,
          bits: msg.bits,
          emoteOffsets: Object.fromEntries(msg.emoteOffsets ?? []),
          userLevel,
          messageId: msg.id,
          ...parent,
          ...shared,
        }
      : {
          text,
          bits: msg.bits,
          isCheer: msg.isCheer,
          emoteOffsets: Object.fromEntries(msg.emoteOffsets ?? []),
          userLevel,
          messageId: msg.id,
          ...shared,
        },
    raw: msg,
  };
}

/** conditions.ts's `userLevel` clause (used by e.g. !alerts/!permit's mod-only trigger) reads
 * this off event.data — nothing populated it before, so a "moderator only" trigger silently
 * never fired for anyone. Twitch chat badges have no "follower" concept, so that rank is never
 * produced here; only ranks Twitch chat actually tells us about. */
// biome-ignore lint/suspicious/noExplicitAny: same ChatUser looseness as handleMessage's msg param
export function resolveUserLevel(userInfo: any): UserLevel {
  if (!userInfo) return 'everyone';
  if (userInfo.isBroadcaster) return 'broadcaster';
  if (userInfo.isMod) return 'moderator';
  if (userInfo.isVip) return 'vip';
  if (userInfo.isSubscriber) return 'subscriber';
  return 'everyone';
}
