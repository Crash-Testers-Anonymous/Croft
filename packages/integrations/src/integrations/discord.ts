/**
 * Discord integration. Outbound is webhook-based message posting (no bot
 * required) — discord.send picks a configured webhook by name and posts to
 * it. Inbound bot mode is optional: if a bot token is configured, a
 * discord.js client normalizes messages/commands to the same
 * chat.message/chat.command EventTypes the platform connectors use, with
 * platform: 'discord', so the trigger/action system doesn't need to know
 * Discord is different.
 */
import { Client, Events, GatewayIntentBits } from 'discord.js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

interface DiscordWebhook {
  name: string;
  url: string;
}

interface DiscordConfig {
  webhooks?: DiscordWebhook[];
  botToken?: string;
  commandPrefix?: string;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as DiscordConfig;
  let client: Client | null = null;
  let botConnected = false;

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
          void deps.publish({
            platform: 'discord',
            type: 'chat.command',
            source,
            data: { command, args, channelId: message.channelId, raw: message.content },
          });
          return;
        }
        void deps.publish({
          platform: 'discord',
          type: 'chat.message',
          source,
          data: { text: message.content, channelId: message.channelId },
        });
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
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const webhookName = String(payload.webhook ?? '');
      const webhook = (config.webhooks ?? []).find((w) => w.name === webhookName);
      if (!webhook)
        return { ok: false, error: `no Discord webhook configured with name "${webhookName}"` };
      try {
        const response = await fetch(webhook.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            content: String(payload.message ?? ''),
            username: payload.username ? String(payload.username) : undefined,
            avatar_url: payload.avatarUrl ? String(payload.avatarUrl) : undefined,
            // An action whose message interpolates chat input (e.g. a
            // command echoing the viewer's text) could otherwise be made to
            // ping @everyone/@here or an arbitrary role. Opt in explicitly
            // via payload.allowMentions rather than defaulting to Discord's
            // "parse everything" behavior.
            allowed_mentions: payload.allowMentions
              ? undefined
              : { parse: [], roles: [], users: [] },
          }),
        });
        if (!response.ok)
          return { ok: false, error: `Discord webhook returned ${response.status}` };
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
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
      botToken: { type: 'string' },
      commandPrefix: { type: 'string' },
    },
  },
  commandTypes: ['discord.send'],
  // webhooks[].url is bearer-equivalent (anyone with the URL can post as the
  // configured Discord webhook) — encrypted the same as botToken via
  // config.ts's array-path secret support.
  secretFields: ['botToken', 'webhooks[].url'],
  create,
};
