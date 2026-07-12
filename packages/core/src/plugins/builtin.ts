/**
 * Built-in action steps with real logic (as opposed to the dispatch-only
 * steps in dispatch.ts). Registered through the same ActionStep registry as
 * every other step — core "dogfoods" the Phase 13 plugin SDK for its own
 * first-party behavior rather than special-casing it.
 */
import { actionSteps, actions, type Database, triggers } from '@streamtool/db';
import type { ActionStepContext, Platform, UserLevel } from '@streamtool/shared';
import {
  assertPublicUrl,
  formatDuration,
  isValidYoutubeUrl,
  runSandboxedCode,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { type CommandInfo, deriveCommandInfo, listCommands } from '../commands.js';
import type { ConditionNode } from '../conditions.js';
import { publishActionsChanged, publishCommand } from '../redis.js';
import * as repo from '../repo.js';
import { CONNECTOR_BY_PLATFORM } from './platform-targets.js';
import { registerActionStep } from './registry.js';

// One action step can't pin an event handler slot indefinitely — bounds delay's `ms` and
// http.request's round-trip so a bad/malicious action can't stall the (bounded-concurrency, but
// still finite) event-handling pool forever.
const MAX_DELAY_MS = 5 * 60_000;
const HTTP_REQUEST_TIMEOUT_MS = 10_000;

// Twitch's chat message cap is ~500 chars; other connectors are at least as generous. Leaving
// headroom below that (rather than targeting it exactly) keeps chat.help's output comfortably
// under the limit even after whatever prefix/formatting a connector adds on top.
const CHAT_MESSAGE_MAX_LEN = 450;

/** The chat.command connectors (twitch/chat.ts, youtube/events.ts, tiktok/normalize.ts) all parse
 * `!command arg1 arg2` into `event.data.args: string[]` — shared here so every chat-facing step
 * below reads it the same way instead of re-deriving the same `as { args?: unknown }` cast. Events
 * with no args (chat.message, or a chat.command with none typed) get an empty array, never
 * undefined, so callers can index into it without an extra null check. */
function commandArgs(event: { data: unknown }): string[] {
  const args = (event.data as { args?: unknown } | undefined)?.args;
  return Array.isArray(args) ? (args as string[]) : [];
}

/** Chat text lives under a different key per connector — twitch/chat.ts uses `text`,
 * youtube/events.ts and tiktok/normalize.ts use `message` — so chat.link_guard needs to check
 * both rather than picking one. */
function chatMessageText(event: { data: unknown }): string {
  const data = event.data as { message?: unknown; text?: unknown } | undefined;
  return String(data?.message ?? data?.text ?? '');
}

const CHAT_LINK_PATTERN = /\bhttps?:\/\/\S+/i;

const VALID_USER_LEVELS: UserLevel[] = [
  'everyone',
  'follower',
  'subscriber',
  'vip',
  'moderator',
  'broadcaster',
];

/** Same condition-tree shape packages/dashboard/lib/actions-core.ts's saveChatCommandTrigger
 * builds for a `!command add`-created command — must stay in sync with that, and with
 * commands.ts's deriveCommandInfo, which is what reads it back. */
function buildCommandConditionTree(name: string, minLevel: UserLevel): ConditionNode {
  const children: ConditionNode[] = [
    { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
    { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: name } },
  ];
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }
  return { kind: 'and', children };
}

/** Surgical edit for `!command permission` — replaces (or adds/removes) the userLevel clause
 * within an existing tree instead of rebuilding it from scratch, so any other clause a streamer
 * added by hand on the dashboard (a platform restriction, say) survives untouched. Only handles
 * the top-level-'and' shape buildCommandConditionTree itself produces; a tree that doesn't match
 * (hand-built into something more exotic) is left alone and the caller reports that edit refused. */
function withUpdatedPermission(tree: unknown, minLevel: UserLevel): ConditionNode | null {
  if (
    !tree ||
    typeof tree !== 'object' ||
    (tree as ConditionNode).kind !== 'and' ||
    !Array.isArray((tree as { children?: unknown }).children)
  ) {
    return null;
  }
  const node = tree as { kind: 'and'; children: ConditionNode[] };
  const children = node.children.filter(
    (c) => !(c.kind === 'clause' && c.clause.kind === 'userLevel'),
  );
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }
  return { kind: 'and', children };
}

/** Shared by chat.send and chat.help — both just need to get a rendered message out to one or
 * all connected chat platforms. Resolves 'all' the same way chat.send always has. */
async function sendChatMessage(
  publisher: Redis,
  targetPlatform: Platform | 'all' | undefined,
  contextPlatform: Platform,
  message: string,
): Promise<void> {
  const resolved = targetPlatform ?? contextPlatform;
  const platforms =
    resolved === 'all' ? (['twitch', 'youtube', 'tiktok'] as const) : ([resolved] as const);
  for (const platform of platforms) {
    const target = CONNECTOR_BY_PLATFORM[platform];
    if (!target) continue;
    await publishCommand(publisher, { target, type: 'chat.send', payload: { message } });
  }
}

/**
 * Renders the derived command list into one chat-appropriate message. Only commands with a
 * clean literal name are listed by name — a chatter can't type a regex pattern, and a
 * "complex"/ambiguous action has no single name to show — so those are silently omitted from
 * the rendered list rather than shown as a broken-looking entry (they're still visible on the
 * Dashboard's Commands page, which shows the raw pattern). Disabled commands are also omitted:
 * this is what fires in chat right now, not a full inventory.
 *
 * Truncates rather than silently overflowing the platform's message-length limit: once adding
 * the next command (plus room for a trailing "+N more") would cross CHAT_MESSAGE_MAX_LEN, it
 * stops and appends how many were left out, so the streamer sees the list was cut instead of the
 * platform (or connector) doing something unexpected with an oversized message.
 */
export function formatCommandsMessage(commands: CommandInfo[]): string {
  const names = commands
    .filter((c) => c.enabled && c.command)
    .map((c) => `!${c.command}`)
    .sort((a, b) => a.localeCompare(b));

  if (names.length === 0) return 'No commands are configured yet.';

  const prefix = 'Commands: ';
  const shown: string[] = [];
  let len = prefix.length;
  for (let i = 0; i < names.length; i++) {
    const sep = shown.length > 0 ? ', ' : '';
    const remainingAfterThis = names.length - i - 1;
    const reserve = remainingAfterThis > 0 ? ` +${remainingAfterThis} more`.length : 0;
    if (len + sep.length + names[i].length + reserve > CHAT_MESSAGE_MAX_LEN) break;
    shown.push(names[i]);
    len += sep.length + names[i].length;
  }

  const omitted = names.length - shown.length;
  return prefix + shown.join(', ') + (omitted > 0 ? ` +${omitted} more` : '');
}

export interface BuiltinStepDeps {
  db: Database;
  publisher: Redis;
  wsBroadcast: (message: unknown) => void;
}

export function registerBuiltinSteps(deps: BuiltinStepDeps): void {
  const { db, publisher, wsBroadcast } = deps;

  registerActionStep(manifest('chat.send'), {
    type: 'chat.send',
    schema: {
      type: 'object',
      properties: { message: { type: 'string' }, platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const message = String(params.message ?? '');
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event.platform, message);
      return { ok: true };
    },
  });

  // Built-in listing companion to chat.send: a streamer wires this up themselves (trigger =
  // chat.command "help" or similar, step = chat.help) the same way as any other action — this
  // just registers the step type, it doesn't create the action for them. Reuses the same
  // command-derivation function (commands.ts) the Dashboard's /commands page and public-api's
  // public endpoint consume, in-process rather than round-tripping through core's own HTTP API.
  registerActionStep(manifest('chat.help'), {
    type: 'chat.help',
    schema: {
      type: 'object',
      properties: { platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const commands = await listCommands(db);
      const message = formatCommandsMessage(commands);
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event.platform, message);
      return { ok: true, output: { message } };
    },
  });

  registerActionStep(manifest('websocket.broadcast'), {
    type: 'websocket.broadcast',
    schema: { type: 'object', properties: { payload: {} } },
    async execute(_context, params) {
      wsBroadcast(params.payload ?? params);
      return { ok: true };
    },
  });

  registerActionStep(manifest('variable.get'), {
    type: 'variable.get',
    schema: {
      type: 'object',
      properties: { scope: { enum: ['global', 'user'] }, key: { type: 'string' } },
    },
    async execute(context, params) {
      const scope = (params.scope as 'global' | 'user') ?? 'global';
      const userId = scope === 'user' ? context.event.source.userId : undefined;
      const value = await repo.getVariable(db, scope, String(params.key), userId);
      return { ok: true, output: value };
    },
  });

  registerActionStep(manifest('variable.set'), {
    type: 'variable.set',
    schema: {
      type: 'object',
      properties: { scope: { enum: ['global', 'user'] }, key: { type: 'string' }, value: {} },
    },
    async execute(context, params) {
      const scope = (params.scope as 'global' | 'user') ?? 'global';
      const userId = scope === 'user' ? context.event.source.userId : undefined;
      await repo.setVariable(db, scope, String(params.key), params.value, userId);
      return { ok: true };
    },
  });

  registerActionStep(manifest('points.add'), {
    type: 'points.add',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.subtract'), {
    type: 'points.subtract',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        -Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.redeem'), {
    type: 'points.redeem',
    schema: { type: 'object', properties: { itemId: { type: 'number' } } },
    async execute(context, params) {
      const result = await repo.redeemStoreItem(
        db,
        Number(params.itemId),
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
      );
      if (
        result.ok &&
        result.item?.fulfillmentType === 'action_trigger' &&
        result.item.linkedActionId
      ) {
        context.log(
          `points.redeem: item ${result.item.id} fired linked action ${result.item.linkedActionId}`,
        );
        // Linked-action execution is wired up by the executor, which owns running whole actions;
        // this step only records the redemption and reports which action should fire next.
        return { ok: true, output: { linkedActionId: result.item.linkedActionId } };
      }
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
  });

  // Chat-typed counterpart to points.redeem — that step takes a numeric itemId (set by whoever
  // built the action, e.g. a channel-points redemption trigger); this one resolves a viewer-typed
  // item NAME instead, since a chat command has no id to reference. Same underlying
  // repo.redeemStoreItem, same linked-action chaining (see executor.ts's runAction).
  registerActionStep(manifest('redeem.command'), {
    type: 'redeem.command',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event.platform,
          message,
        );

      if (args.length === 0) {
        const items = await repo.listStoreItems(db);
        await reply(
          items.length === 0
            ? 'No redeemable items right now.'
            : `Redeemable: ${items.map((i) => `${i.name} (${i.cost})`).join(', ')}`,
        );
        return { ok: true };
      }

      const itemName = args.join(' ');
      const item = await repo.findStoreItemByName(db, itemName);
      if (!item) {
        await reply(`No item named "${itemName}". Type !redeem to see what's available.`);
        return { ok: true };
      }

      const result = await repo.redeemStoreItem(
        db,
        item.id,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
      );
      if (!result.ok) {
        await reply(result.error ?? 'Redemption failed.');
        return { ok: true };
      }
      await reply(`${context.event.source.username} redeemed ${item.name}!`);

      if (result.item?.fulfillmentType === 'action_trigger' && result.item.linkedActionId) {
        context.log(
          `redeem.command: item ${result.item.id} fired linked action ${result.item.linkedActionId}`,
        );
        return { ok: true, output: { linkedActionId: result.item.linkedActionId } };
      }
      return { ok: true };
    },
  });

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
        sendChatMessage(publisher, undefined, context.event.platform, message);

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
        payload: { url: query },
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
      await sendChatMessage(publisher, undefined, context.event.platform, 'Skipped.');
      return { ok: true };
    },
  });

  registerActionStep(manifest('points.balance'), {
    type: 'points.balance',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      const label = await repo.getCurrencyLabel(db);
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        `${context.event.source.displayName || context.event.source.username}: ${balance} ${label}`,
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.give'), {
    type: 'points.give',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event.platform,
          message,
        );
      const targetUsername = (args[0] ?? '').replace(/^@/, '');
      const amount = Number(args[1]);
      if (!targetUsername || !Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !give <user> <amount>');
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      if (targetUsername.toLowerCase() === context.event.source.username.toLowerCase()) {
        await reply(`You can't give ${label} to yourself.`);
        return { ok: true };
      }
      const recipient = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!recipient) {
        await reply(`${targetUsername} hasn't earned any ${label} yet.`);
        return { ok: true };
      }
      const result = await repo.transferLoyaltyPoints(
        db,
        context.event.platform,
        { userId: context.event.source.userId, username: context.event.source.username },
        { userId: recipient.userId, username: recipient.username },
        amount,
      );
      if (!result) {
        await reply(`You don't have ${amount} ${label} to give.`);
        return { ok: true };
      }
      await reply(`Gave ${amount} ${label} to ${recipient.username}.`);
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('points.leaderboard'), {
    type: 'points.leaderboard',
    schema: {
      type: 'object',
      properties: { platform: { type: 'string' }, limit: { type: 'number' } },
    },
    async execute(context, params) {
      const limit = Math.min(Math.max(1, Number(params.limit ?? 5)), 10);
      const rows = await repo.getLeaderboard(db, limit);
      const label = await repo.getCurrencyLabel(db);
      const message =
        rows.length === 0
          ? `No ${label} tracked yet.`
          : `Top ${label}: ${rows.map((r, i) => `${i + 1}. ${r.username} (${r.balance})`).join(', ')}`;
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        message,
      );
      return { ok: true, output: { rows } };
    },
  });

  // --- Quotes ---

  registerActionStep(manifest('quote.command'), {
    type: 'quote.command',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event.platform,
          message,
        );

      const sub = args[0]?.toLowerCase();
      if (sub === 'add') {
        const text = args.slice(1).join(' ').trim();
        if (!text) {
          await reply('Usage: !quote add <text>');
          return { ok: true };
        }
        const quote = await repo.addQuote(db, text, context.event.source.username || null);
        await reply(`Added quote #${quote.id}.`);
        return { ok: true, output: quote };
      }
      if (sub === 'del' || sub === 'delete' || sub === 'remove') {
        const id = Number(args[1]);
        if (!Number.isInteger(id)) {
          await reply('Usage: !quote del <number>');
          return { ok: true };
        }
        const deleted = await repo.deleteQuote(db, id);
        await reply(deleted ? `Deleted quote #${id}.` : `No quote #${id}.`);
        return { ok: true };
      }

      const requestedId = sub !== undefined && /^\d+$/.test(sub) ? Number(sub) : undefined;
      const quote =
        requestedId !== undefined
          ? await repo.getQuoteById(db, requestedId)
          : await repo.getRandomQuote(db);

      if (!quote) {
        await reply(
          requestedId !== undefined
            ? `No quote #${requestedId}.`
            : 'No quotes yet — add one with !quote add <text>',
        );
        return { ok: true };
      }
      await reply(`Quote #${quote.id}: ${quote.text}`);
      return { ok: true, output: quote };
    },
  });

  // --- Chat games ---

  const EIGHT_BALL_RESPONSES = [
    'It is certain.',
    'Without a doubt.',
    'Yes, definitely.',
    'You may rely on it.',
    'As I see it, yes.',
    'Most likely.',
    'Outlook good.',
    'Signs point to yes.',
    'Reply hazy, try again.',
    'Ask again later.',
    'Better not tell you now.',
    'Cannot predict now.',
    'Concentrate and ask again.',
    "Don't count on it.",
    'My reply is no.',
    'My sources say no.',
    'Outlook not so good.',
    'Very doubtful.',
  ];

  registerActionStep(manifest('game.8ball'), {
    type: 'game.8ball',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const response =
        EIGHT_BALL_RESPONSES[Math.floor(Math.random() * EIGHT_BALL_RESPONSES.length)];
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        `🎱 ${response}`,
      );
      return { ok: true, output: { response } };
    },
  });

  // 50/50 double-or-nothing — no house edge by design, this is a fun/self-contained MVP, not a
  // gambling-economy feature (no configurable odds/limits — that'd need product input on what
  // "fair" means here, so it's left at the simplest defensible default).
  registerActionStep(manifest('game.roulette'), {
    type: 'game.roulette',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event.platform,
          message,
        );
      const amount = Number(args[0]);
      if (!Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !roulette <amount>');
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      if (balance < amount) {
        await reply(`You only have ${balance} ${label}.`);
        return { ok: true };
      }
      const won = Math.random() < 0.5;
      const newBalance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        won ? amount : -amount,
        'roulette',
      );
      await reply(
        won
          ? `🎰 ${context.event.source.username} won ${amount} ${label}! Balance: ${newBalance}.`
          : `🎰 ${context.event.source.username} lost ${amount} ${label}. Balance: ${newBalance}.`,
      );
      return { ok: true, output: { won, balance: newBalance } };
    },
  });

  // Chat-initiated hype message — deliberately distinct from the platform's real raid event
  // (see @streamtool/shared's EventType 'raid', already handled by alert-box etc.); this is a
  // "!raid <channel>" fun/community command with no platform API call behind it.
  registerActionStep(manifest('game.raid'), {
    type: 'game.raid',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const target = (args[0] ?? '').replace(/^@/, '');
      const message = target
        ? `🚨 ${context.event.source.username} is leading a raid on ${target}! Let's go! 🚨`
        : `🚨 ${context.event.source.username} is starting a raid! 🚨`;
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        message,
      );
      return { ok: true };
    },
  });

  // Purely core-side — stream_sessions is populated by logging.ts's stream.online/offline
  // handling regardless of the chat/event logging opt-in (see its own doc comment), so this
  // works even with logging fully disabled. Unlike !followage/!accountage below, uptime needs no
  // per-platform API call at all.
  registerActionStep(manifest('stream.uptime'), {
    type: 'stream.uptime',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const startedAt = await repo.getOpenSessionStartedAt(db, context.event.platform);
      const message = startedAt
        ? `Live for ${formatDuration(Date.now() - startedAt.getTime())}.`
        : "Not currently live on this platform — or the stream just started and hasn't registered yet.";
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        message,
      );
      return { ok: true, output: { startedAt } };
    },
  });

  // Unlike every other builtin step, these two don't answer in chat themselves — only the
  // platform service (twitch, youtube) holds the OAuth token needed to actually call
  // Get Channel Followers / Get Users / channels.list, so this just forwards the caller's
  // identity (and an optional @mentioned target from chat args) as an OutboundCommand and lets
  // packages/twitch/src/commands.ts (or youtube's) look up the answer and reply directly.
  registerActionStep(manifest('stream.followage'), {
    type: 'stream.followage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      if (context.event.platform !== 'twitch') {
        await sendChatMessage(
          publisher,
          undefined,
          context.event.platform,
          'Followage is only available on Twitch right now.',
        );
        return { ok: true };
      }
      const args = commandArgs(context.event);
      const targetUsername = args[0] ? args[0].replace(/^@/, '') : undefined;
      await publishCommand(publisher, {
        target: CONNECTOR_BY_PLATFORM.twitch!,
        type: 'twitch.followage',
        payload: {
          userId: context.event.source.userId,
          username: context.event.source.username,
          ...(targetUsername ? { targetUsername } : {}),
        },
      });
      return { ok: true };
    },
  });

  registerActionStep(manifest('stream.accountage'), {
    type: 'stream.accountage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const platform = context.event.platform;
      if (platform !== 'twitch' && platform !== 'youtube') {
        await sendChatMessage(
          publisher,
          undefined,
          platform,
          'Account age is only available on Twitch and YouTube right now.',
        );
        return { ok: true };
      }
      const args = commandArgs(context.event);
      // YouTube's handler only supports checking your own account (see its own doc comment on
      // why resolving a mentioned username needs a costlier search.list call) — a target arg is
      // silently ignored there rather than erroring, same as Twitch falling back to the caller
      // when no target was typed.
      const targetUsername =
        platform === 'twitch' && args[0] ? args[0].replace(/^@/, '') : undefined;
      await publishCommand(publisher, {
        target: CONNECTOR_BY_PLATFORM[platform]!,
        type: platform === 'twitch' ? 'twitch.accountage' : 'youtube.accountage',
        payload: {
          userId: context.event.source.userId,
          username: context.event.source.username,
          ...(targetUsername ? { targetUsername } : {}),
        },
      });
      return { ok: true };
    },
  });

  // Mod-only (gated by the trigger's userLevel clause, not by this step). Toggles the alert-box
  // overlay's popups/FX on or off without disconnecting it — see packages/overlays/src's
  // alerts-gate.ts, which polls this same global 'alerts_enabled' variable.
  registerActionStep(manifest('alerts.toggle'), {
    type: 'alerts.toggle',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const mode = (commandArgs(context.event)[0] ?? '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        await sendChatMessage(
          publisher,
          undefined,
          context.event.platform,
          'Usage: !alerts on|off',
        );
        return { ok: true };
      }
      await repo.setVariable(db, 'global', 'alerts_enabled', mode === 'on');
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `Alerts & FX are now ${mode === 'on' ? 'enabled' : 'disabled'}.`,
      );
      return { ok: true, output: { enabled: mode === 'on' } };
    },
  });

  // Mod-only. Grants the mentioned viewer a one-time exemption from chat.link_guard below —
  // resolved via the same loyalty-account username lookup !give uses (a local cache of who's
  // chatted, not a platform API call), since there's no cross-platform username→id lookup
  // otherwise. Consumed the moment chat.link_guard sees them post a link, not time-boxed.
  registerActionStep(manifest('permit.grant'), {
    type: 'permit.grant',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event.platform, message);
      const targetUsername = (commandArgs(context.event)[0] ?? '').replace(/^@/, '');
      if (!targetUsername) {
        await reply('Usage: !permit <user>');
        return { ok: true };
      }
      const account = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!account) {
        await reply(`${targetUsername} hasn't chatted yet — can't permit them.`);
        return { ok: true };
      }
      await repo.setVariable(db, 'user', 'link_permit', true, account.userId);
      await reply(`${account.username} may post one link.`);
      return { ok: true, output: { userId: account.userId } };
    },
  });

  // The enforcement half of permit.grant above — wired up (via migration, not a starter command)
  // to fire on every chat.message, not a !command. A minimal, deliberately narrow slice of the
  // full automod rule engine planned for Tier 3 (colors/symbols/words/AI evasion detection):
  // this only ever looks at bare URLs. Silently no-ops on a platform with no messageId to delete
  // (TikTok) rather than erroring — the chat warning below still gets sent either way.
  registerActionStep(manifest('chat.link_guard'), {
    type: 'chat.link_guard',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      if (!CHAT_LINK_PATTERN.test(chatMessageText(event))) return { ok: true };
      const level = (event.data as { userLevel?: string } | undefined)?.userLevel ?? 'everyone';
      if (level === 'moderator' || level === 'broadcaster') return { ok: true };

      const permitted = await repo.getVariable(db, 'user', 'link_permit', event.source.userId);
      if (permitted === true) {
        await repo.setVariable(db, 'user', 'link_permit', false, event.source.userId); // one-time — consume it
        return { ok: true, output: { permitted: true } };
      }

      const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
      const target = CONNECTOR_BY_PLATFORM[event.platform];
      if (target && messageId) {
        await publishCommand(publisher, {
          target,
          type: 'mod.delete_message',
          payload: { messageId: String(messageId) },
        });
      }
      await sendChatMessage(
        publisher,
        undefined,
        event.platform,
        `${event.source.username}, links aren't allowed. A mod can !permit you to post one.`,
      );
      return { ok: true, output: { blocked: true } };
    },
  });

  // Pushes straight to the 'counter' overlay via the existing overlay.trigger command path
  // (packages/overlays/src/index.ts's handleOverlayTriggerCommand) — no new overlays-side command
  // handling needed, same trick song.request/song.skip use for the media-request overlay.
  async function notifyCounterOverlay(
    counterId: number,
    name: string,
    value: number,
  ): Promise<void> {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'counter', type: 'counter.update', data: { counterId, name, value } },
    });
  }

  registerActionStep(manifest('counter.increment'), {
    type: 'counter.increment',
    schema: {
      type: 'object',
      properties: { counterId: { type: 'number' }, amount: { type: 'number' } },
    },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const amount = Number(params.amount ?? 1);
      const result = await repo.adjustCounter(db, counterId, amount);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name}: ${result.value}`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.decrement'), {
    type: 'counter.decrement',
    schema: {
      type: 'object',
      properties: { counterId: { type: 'number' }, amount: { type: 'number' } },
    },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const amount = Number(params.amount ?? 1);
      const result = await repo.adjustCounter(db, counterId, -amount);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name}: ${result.value}`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.reset'), {
    type: 'counter.reset',
    schema: { type: 'object', properties: { counterId: { type: 'number' } } },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const result = await repo.resetCounter(db, counterId);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name} reset to 0.`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.get'), {
    type: 'counter.get',
    schema: { type: 'object', properties: { counterId: { type: 'number' } } },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const counter = await repo.getCounter(db, counterId);
      const name = counter?.name ?? 'Counter';
      const value = await repo.getCounterValue(db, counterId);
      await sendChatMessage(publisher, undefined, context.event.platform, `${name}: ${value}`);
      return { ok: true, output: { name, value } };
    },
  });

  // Mod-only. Lets a streamer manage simple text-reply commands entirely from chat — mirrors
  // packages/dashboard/lib/actions-core.ts's createSimpleReplyCommand/saveChatCommandTrigger, but
  // runs in-process against the same tables http.ts's /actions* routes use (no HTTP round trip)
  // since this executes inside core itself. Deliberately restricted to commands this feature
  // itself created (a single chat.send step) for edit/remove — a mod chat-editing/deleting a
  // complex multi-step dashboard-built action by accident would be a bad surprise, so those are
  // refused with a pointer to the dashboard instead of silently mangled.
  registerActionStep(manifest('command.manage'), {
    type: 'command.manage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event.platform, message);
      const sub = (args[0] ?? '').toLowerCase();
      const usage =
        'Usage: !command add <name> <reply> | edit <name> <reply> | remove <name> | ' +
        'cooldown <name> <seconds> | permission <name> <everyone|follower|subscriber|vip|moderator|broadcaster> | ' +
        'enable <name> | disable <name>';

      async function findCommand(name: string) {
        const rows = await repo.loadAllEventActionsWithTriggers(db);
        for (const row of rows) {
          const info = deriveCommandInfo(row, row.trigger);
          if (info?.command === name) return { row, info };
        }
        return null;
      }

      async function invalidate() {
        repo.invalidateActionCache();
        await publishActionsChanged(publisher);
      }

      if (sub === 'add') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        const text = args.slice(2).join(' ').trim();
        if (!name || !text) {
          await reply(usage);
          return { ok: true };
        }
        if (await findCommand(name)) {
          await reply(`!${name} already exists.`);
          return { ok: true };
        }
        const [action] = await db
          .insert(actions)
          .values({ name: `!${name}`, enabled: true })
          .returning();
        await db.insert(triggers).values({
          actionId: action.id,
          triggerType: 'event',
          conditionTree: buildCommandConditionTree(name, 'everyone'),
          cooldownMs: 0,
          cooldownScope: 'global',
        });
        await db
          .insert(actionSteps)
          .values({
            actionId: action.id,
            position: 0,
            stepType: 'chat.send',
            params: { message: text },
          });
        await invalidate();
        await reply(`Added !${name}.`);
        return { ok: true, output: { actionId: action.id } };
      }

      if (sub === 'edit') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        const text = args.slice(2).join(' ').trim();
        if (!name || !text) {
          await reply(usage);
          return { ok: true };
        }
        const found = await findCommand(name);
        if (!found) {
          await reply(`No command named !${name}.`);
          return { ok: true };
        }
        const steps = await repo.loadActionSteps(db, found.row.id);
        if (steps.length !== 1 || steps[0].stepType !== 'chat.send') {
          await reply(
            `!${name} isn't a simple text-reply command — edit it from the dashboard instead.`,
          );
          return { ok: true };
        }
        await db
          .update(actionSteps)
          .set({ params: { message: text } })
          .where(eq(actionSteps.id, steps[0].id));
        await invalidate();
        await reply(`Updated !${name}.`);
        return { ok: true };
      }

      if (sub === 'remove' || sub === 'delete') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        if (!name) {
          await reply(usage);
          return { ok: true };
        }
        const found = await findCommand(name);
        if (!found) {
          await reply(`No command named !${name}.`);
          return { ok: true };
        }
        const steps = await repo.loadActionSteps(db, found.row.id);
        if (steps.length !== 1 || steps[0].stepType !== 'chat.send') {
          await reply(
            `!${name} isn't a simple text-reply command — remove it from the dashboard instead.`,
          );
          return { ok: true };
        }
        await db.delete(actions).where(eq(actions.id, found.row.id));
        await invalidate();
        await reply(`Removed !${name}.`);
        return { ok: true };
      }

      if (sub === 'cooldown') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        const seconds = Number(args[2]);
        if (!name || !Number.isFinite(seconds) || seconds < 0) {
          await reply(usage);
          return { ok: true };
        }
        const found = await findCommand(name);
        if (!found) {
          await reply(`No command named !${name}.`);
          return { ok: true };
        }
        await db
          .update(triggers)
          .set({ cooldownMs: Math.round(seconds * 1000) })
          .where(eq(triggers.id, found.row.trigger.id));
        await invalidate();
        await reply(`!${name} cooldown set to ${seconds}s.`);
        return { ok: true };
      }

      if (sub === 'permission' || sub === 'perm') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        const level = (args[2] ?? '').toLowerCase() as UserLevel;
        if (!name || !VALID_USER_LEVELS.includes(level)) {
          await reply(usage);
          return { ok: true };
        }
        const found = await findCommand(name);
        if (!found) {
          await reply(`No command named !${name}.`);
          return { ok: true };
        }
        const newTree = withUpdatedPermission(found.row.trigger.conditionTree, level);
        if (!newTree) {
          await reply(
            `!${name}'s trigger is too custom to edit this way — use the dashboard instead.`,
          );
          return { ok: true };
        }
        await db
          .update(triggers)
          .set({ conditionTree: newTree })
          .where(eq(triggers.id, found.row.trigger.id));
        await invalidate();
        await reply(`!${name} permission set to ${level}.`);
        return { ok: true };
      }

      if (sub === 'enable' || sub === 'disable') {
        const name = (args[1] ?? '').replace(/^!/, '').toLowerCase();
        if (!name) {
          await reply(usage);
          return { ok: true };
        }
        const found = await findCommand(name);
        if (!found) {
          await reply(`No command named !${name}.`);
          return { ok: true };
        }
        await db
          .update(actions)
          .set({ enabled: sub === 'enable' })
          .where(eq(actions.id, found.row.id));
        await invalidate();
        await reply(`!${name} ${sub === 'enable' ? 'enabled' : 'disabled'}.`);
        return { ok: true };
      }

      await reply(usage);
      return { ok: true };
    },
  });

  registerActionStep(manifest('delay'), {
    type: 'delay',
    schema: { type: 'object', properties: { ms: { type: 'number' } } },
    async execute(_context, params) {
      const ms = Math.min(Math.max(0, Number(params.ms ?? 0)), MAX_DELAY_MS);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { ok: true };
    },
  });

  registerActionStep(manifest('conditional'), {
    type: 'conditional',
    schema: { type: 'object', properties: { field: { type: 'string' }, equals: {} } },
    async execute(context, params) {
      const actual = (context.event.data as Record<string, unknown>)?.[String(params.field)];
      const matched = actual === params.equals;
      return { ok: true, output: { matched } };
    },
  });

  registerActionStep(manifest('http.request'), {
    type: 'http.request',
    schema: {
      type: 'object',
      properties: { url: { type: 'string' }, method: { type: 'string' }, body: {} },
    },
    async execute(_context, params) {
      try {
        const url = String(params.url ?? '');
        await assertPublicUrl(url);
        const response = await fetch(url, {
          method: String(params.method ?? 'GET'),
          headers: { 'content-type': 'application/json' },
          body: params.body ? JSON.stringify(params.body) : undefined,
          signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
        });
        return { ok: response.ok, output: { status: response.status } };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  });

  registerActionStep(manifest('code.execute'), {
    type: 'code.execute',
    schema: { type: 'object', properties: { code: { type: 'string' } } },
    async execute(context, params) {
      const result = await runSandboxedCode(String(params.code ?? ''), {
        event: context.event,
        variables: {
          get: (scope, key, userId) => context.getVariable(scope, key, userId),
          set: (scope, key, value, userId) => context.setVariable(scope, key, value, userId),
        },
        emit: (event) => context.emit(event as never),
      });
      for (const line of result.logs) context.log(`[code.execute] ${line}`);
      return result.ok
        ? { ok: true, output: result.returnValue }
        : { ok: false, error: result.error };
    },
  });
}

function manifest(name: string) {
  return { name, type: 'action-step' as const, version: '0.1.0', entry: 'builtin' };
}
