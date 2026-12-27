/**
 * Discord integration. Outbound has two modes: webhook-based posting (no bot
 * required — discord.send picks a configured webhook by name and posts to
 * it) and bot-authenticated sends (posts as the bot's own identity via the
 * discord.js client, required for a bot to actually reply/react as itself
 * rather than through a decoupled webhook). Inbound bot mode is optional: if
 * a bot token is configured, the same discord.js client normalizes
 * messages/commands to the chat.message/chat.command EventTypes the
 * platform connectors use, with platform: 'discord', so the trigger/action
 * system doesn't need to know Discord is different.
 */
import { createLogger } from '@streamtool/shared';
import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

// M2 in the engineering review: unlike every other integration that fetches a streamer-supplied
// URL (http-poll, websocket-client, donordrive — see net-guard.ts), this webhook send never went
// through the SSRF guard at all, and the fetch had no timeout. A full DNS-pinning guard is more
// than this needs, though — a Discord webhook URL is inherently fixed-purpose (it can only ever
// be a real discord.com/discordapp.com webhook endpoint, never an arbitrary streamer-chosen
// target the way http-poll's URL is), so a hostname allowlist is the correct-shaped fix here
// rather than net-guard.ts's DNS-resolution machinery.
const ALLOWED_WEBHOOK_HOSTS = new Set(['discord.com', 'discordapp.com']);
const WEBHOOK_FETCH_TIMEOUT_MS = 10_000;

function isAllowedWebhookUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && ALLOWED_WEBHOOK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** True when Discord will never take this mirror request: bad content (400, or AutoMod's 200000
 * and 200001), or a message to edit that is gone or not ours. */
function isRefusal(payload: Record<string, unknown>, status?: number, code?: unknown): boolean {
  if (!payload.mirror) return false;
  if (status === 400 || code === 200000 || code === 200001) return true;
  return !!payload.editMessageId && (status === 403 || status === 404);
}

interface DiscordWebhook {
  name: string;
  url: string;
}

/** Named channel-to-purpose mapping (e.g. "clips", "live-notifications") — lets an action target
 * a channel by what it's for instead of a raw channel ID, and lets discord.send bot-post to it
 * without a separately-configured webhook. */
interface DiscordChannelMapping {
  purpose: string;
  channelId: string;
}

interface DiscordConfig {
  webhooks?: DiscordWebhook[];
  channels?: DiscordChannelMapping[];
  botToken?: string;
  commandPrefix?: string;
  /** The Discord mirror (social/mirror.ts) is off until one of these names a channel. */
  mirrorChannelId?: string;
  mirrorWebhook?: string;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as DiscordConfig;
  let client: Client | null = null;
  let botConnected = false;
  let mirrorError: string | null = null;
  // Keeps a failing mirror visible on the Integrations page.
  const mirrorResult = (payload: Record<string, unknown>, result: ActionStepResult) => {
    if (payload.mirror) mirrorError = result.ok ? null : `Chat mirror: ${result.error}`;
    return result;
  };

  return {
    name: 'discord',
    async enable() {
      if (!config.botToken) return;
      client = new Client({
        intents: [
          GatewayIntentBits.Guilds,
          GatewayIntentBits.GuildMessages,
          GatewayIntentBits.MessageContent,
        ],
      });
      const prefix = config.commandPrefix ?? '!';
      client.on(Events.MessageCreate, (message) => {
        if (message.author.bot) return;
        const source = {
          userId: message.author.id,
          username: message.author.username,
          displayName: message.member?.displayName ?? message.author.username,
          avatarUrl: message.author.displayAvatarURL(),
        };
        if (message.content.startsWith(prefix)) {
          const [command, ...args] = message.content.slice(prefix.length).split(/\s+/);
          deps
            .publish({
              platform: 'discord',
              type: 'chat.command',
              source,
              data: { command, args, channelId: message.channelId, raw: message.content },
            })
            .catch((err) =>
              log.error('failed to publish discord chat.command event', { error: err }),
            );
          return;
        }
        deps
          .publish({
            platform: 'discord',
            type: 'chat.message',
            source,
            data: { text: message.content, channelId: message.channelId },
          })
          .catch((err) =>
            log.error('failed to publish discord chat.message event', { error: err }),
          );
      });
      client.on(Events.ClientReady, () => {
        botConnected = true;
      });
      await client.login(config.botToken);
    },
    async disable() {
      await client?.destroy();
      client = null;
      botConnected = false;
    },
    isConnected() {
      // Outbound webhooks have no persistent connection to report — this
      // reflects the optional bot connection, which is the only stateful part.
      return botConnected;
    },
    lastError: () => mirrorError,
    async handleCommand(type, payload): Promise<ActionStepResult> {
      return mirrorResult(payload, await send(type, payload));
    },
  };

  async function send(_type: string, payload: Record<string, unknown>): Promise<ActionStepResult> {
    const message = String(payload.message ?? '');

    // Resolution precedence: explicit channelId > purpose (looked up in config.channels) >
    // webhook (original, still-supported behavior). The first of these present wins — an
    // action that only ever set `webhook` keeps working unchanged; channelId/purpose route
    // through the bot's own identity instead of a webhook, which is required for the bot to
    // actually reply/react as itself (a webhook is a separate, decoupled identity that can't).
    let channelId = payload.channelId ? String(payload.channelId) : undefined;
    if (!channelId && payload.purpose) {
      const mapping = (config.channels ?? []).find((c) => c.purpose === String(payload.purpose));
      if (!mapping)
        return {
          ok: false,
          error: `no Discord channel configured for purpose "${payload.purpose}"`,
        };
      channelId = mapping.channelId;
    }

    if (channelId) {
      if (!client || !botConnected)
        return {
          ok: false,
          error: 'Discord bot is not connected — configure a botToken to send as the bot',
        };
      try {
        const channel = await client.channels.fetch(channelId);
        if (!channel?.isSendable())
          return { ok: false, error: `Discord channel "${channelId}" is not sendable` };
        // The mirror rewrites a message when something in it is deleted.
        if (payload.editMessageId) {
          const sent = await channel.messages.fetch(String(payload.editMessageId));
          await sent.edit({
            content: message,
            allowedMentions: { parse: [] },
            flags: MessageFlags.SuppressEmbeds,
          });
          return { ok: true };
        }
        const sent = await channel.send({
          content: message,
          // Same opt-in-only mention policy as the webhook path below — a bot-authenticated
          // send has the same risk of an interpolated message pinging @everyone/a role.
          allowedMentions: payload.allowMentions ? undefined : { parse: [] },
          // A mirror full of link previews is unreadable.
          ...(payload.mirror ? { flags: MessageFlags.SuppressEmbeds as const } : {}),
        });
        return payload.mirror ? { ok: true, output: { id: sent.id } } : { ok: true };
      } catch (err) {
        const { status, code } = err as { status?: number; code?: unknown };
        return {
          ok: false,
          error: (err as Error).message,
          ...(isRefusal(payload, status, code) ? { output: { refused: true } } : {}),
        };
      }
    }

    const webhookName = String(payload.webhook ?? '');
    const webhook = (config.webhooks ?? []).find((w) => w.name === webhookName);
    if (!webhook)
      return { ok: false, error: `no Discord webhook configured with name "${webhookName}"` };
    if (!isAllowedWebhookUrl(webhook.url)) {
      return {
        ok: false,
        error: `webhook "${webhookName}" is not a discord.com/discordapp.com HTTPS URL — refusing to send`,
      };
    }
    try {
      const url = new URL(webhook.url);
      const editing = payload.editMessageId ? String(payload.editMessageId) : undefined;
      if (editing) url.pathname += `/messages/${encodeURIComponent(editing)}`;
      // Without wait=true Discord answers 204 and no message id, so nothing could be edited.
      else if (payload.mirror) url.searchParams.set('wait', 'true');
      const response = await fetch(payload.mirror ? url.toString() : webhook.url, {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(WEBHOOK_FETCH_TIMEOUT_MS),
        body: JSON.stringify({
          content: message,
          username: payload.username ? String(payload.username) : undefined,
          avatar_url: payload.avatarUrl ? String(payload.avatarUrl) : undefined,
          // An action whose message interpolates chat input (e.g. a
          // command echoing the viewer's text) could otherwise be made to
          // ping @everyone/@here or an arbitrary role. Opt in explicitly
          // via payload.allowMentions rather than defaulting to Discord's
          // "parse everything" behavior.
          allowed_mentions: payload.allowMentions ? undefined : { parse: [], roles: [], users: [] },
          flags: payload.mirror ? MessageFlags.SuppressEmbeds : undefined,
        }),
      });
      if (!response.ok) {
        const retryAfter = response.status === 429 && Number(response.headers.get('retry-after'));
        const { code } = payload.mirror
          ? ((await response.json().catch(() => ({}))) as { code?: unknown })
          : { code: undefined };
        return {
          ok: false,
          error: `Discord webhook returned ${response.status}`,
          ...(retryAfter ? { output: { retryAfterMs: retryAfter * 1000 } } : {}),
          ...(isRefusal(payload, response.status, code) ? { output: { refused: true } } : {}),
        };
      }
      if (!payload.mirror || editing) return { ok: true };
      const body = (await response.json().catch(() => ({}))) as { id?: string };
      return { ok: true, output: { id: body.id } };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}

export const discordModule: IntegrationModule = {
  name: 'discord',
  configSchema: {
    type: 'object',
    properties: {
      webhooks: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: { type: 'string' }, url: { type: 'string' } },
        },
      },
      channels: {
        type: 'array',
        items: {
          type: 'object',
          properties: { purpose: { type: 'string' }, channelId: { type: 'string' } },
        },
      },
      botToken: { type: 'string' },
      commandPrefix: { type: 'string' },
      mirrorChannelId: { type: 'string' },
      mirrorWebhook: { type: 'string' },
    },
  },
  commandTypes: ['discord.send'],
  // webhooks[].url is bearer-equivalent (anyone with the URL can post as the
  // configured Discord webhook) — encrypted the same as botToken via
  // config.ts's array-path secret support. channelId values in `channels`
  // aren't secret — a channel ID alone is useless without the bot token.
  secretFields: ['botToken', 'webhooks[].url'],
  create,
};
