/**
 * Game queue ("who's up next to play", Tier 3 D4) builtin action steps. Three chat-facing steps:
 *
 *   `queue.join`     — backs `!join`.
 *   `queue.position` — backs `!position`, a viewer checking their own spot without asking in chat.
 *   `queue.manage`   — backs `!queue <subcommand>` (and bare `!queue` with no subcommand — see the
 *                       design decision below). Subcommands: `list` (anyone), `next`/`remove`/
 *                       `clear`/`max` (mod-only, gated inline against event.data.userLevel rather
 *                       than at the trigger level — see this file's own note below for why).
 *
 * Design decision on bare `!queue` (no subcommand): since `!join` already exists as the dedicated
 * join alias, bare `!queue` behaves like `!position` — it shows the caller's own status — rather
 * than joining or listing everyone. `!queue list` is the explicit subcommand for "show everyone
 * currently queued." (Only one action can own the literal `!queue` chat-command trigger in this
 * system's dispatch model — condition trees match on command name, not on sub-args — so `list` and
 * the mod-only subcommands all have to live inside this same `queue.manage` step rather than each
 * subcommand being its own separately-triggered action.)
 *
 * Mod-gating approach: `!queue`'s own seeded trigger has NO userLevel clause (unlike
 * `command.manage`'s own migration, which gates its whole trigger to moderator-only) — `list` must
 * be usable by everyone, so the trigger can't blanket-restrict the command. Individual
 * mod-only subcommands (`next`/`remove`/`clear`/`max`) are gated inside this step's own execute(),
 * reading `event.data.userLevel` the same inline way chat.link_guard already does, replying with a
 * "mod-only" message instead of silently no-op'ing for a non-mod who tries one.
 *
 * Overlay updates: every join/leave/pop/remove/clear pushes `overlay.trigger` with
 * `{overlay: 'queue', type: 'queue.update', data: {entries: [...]}}` — the exact
 * `{overlay, type, data}` shape `packages/overlays/src/index.ts`'s handleOverlayTriggerCommand
 * expects (see commit e2f04d0 for the real bug that shipped from getting this shape wrong on the
 * bingo overlay — worth restating here since it's an easy mistake to repeat).
 */
import type { UserLevel } from '@streamtool/shared';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const QUEUE_OVERLAY = 'queue';

const MOD_ONLY_SUBCOMMANDS = new Set(['next', 'remove', 'clear', 'max']);

function isModOrAbove(userLevel?: string): boolean {
  return userLevel === 'moderator' || userLevel === 'broadcaster';
}

/** Also for the dashboard's routes, so the overlay follows whoever changed the queue. */
export async function pushQueueToOverlay(
  { db, publisher }: Pick<BuiltinStepDeps, 'db' | 'publisher'>,
  data: Record<string, unknown> = {},
): Promise<void> {
  const entries = await repo.listQueue(db);
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: {
      overlay: QUEUE_OVERLAY,
      type: 'queue.update',
      data: {
        entries: entries.map((e, i) => ({
          username: e.displayName ?? e.username,
          position: i + 1,
        })),
        ...data,
      },
    },
  });
}

export function registerQueueSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  const notifyQueueOverlay = (data: Record<string, unknown>) => pushQueueToOverlay(deps, data);

  // --- Join (backs both !queue and !join) ---
  registerActionStep(manifest('queue.join'), {
    type: 'queue.join',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const source = context.event.source;
      const result = await repo.joinQueue(db, {
        platform: context.event.platform,
        userId: source.userId,
        username: source.username,
        displayName: source.displayName,
      });

      if (!result.ok) {
        if (result.error === 'full') {
          await sendChatMessage(
            publisher,
            undefined,
            context.event,
            `${source.username}, the queue is full. Try again later.`,
          );
        } else if (result.error === 'already-queued') {
          const position = await repo.getQueuePosition(db, context.event.platform, source.userId);
          await sendChatMessage(
            publisher,
            undefined,
            context.event,
            `${source.username}, you're already in the queue at position ${position}.`,
          );
        }
        return { ok: true };
      }

      await notifyQueueOverlay({});
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `${source.username}, you're in the queue at position ${result.position}!`,
      );
      return { ok: true };
    },
  });

  // --- Position (backs !position) ---
  registerActionStep(manifest('queue.position'), {
    type: 'queue.position',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const source = context.event.source;
      const position = await repo.getQueuePosition(db, context.event.platform, source.userId);
      if (position === null) {
        await sendChatMessage(
          publisher,
          undefined,
          context.event,
          `${source.username}, you're not in the queue. Type !join to get in line.`,
        );
        return { ok: true };
      }
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `${source.username}, you're at position ${position} in the queue.`,
      );
      return { ok: true };
    },
  });

  // --- Manage (backs !queue <subcommand>) ---
  registerActionStep(manifest('queue.manage'), {
    type: 'queue.manage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);
      const sub = (args[0] ?? '').toLowerCase();
      const userLevel = (context.event.data as { userLevel?: UserLevel } | undefined)?.userLevel;
      const usage = 'Usage: !queue list | next | remove <user> | clear | max <n> (mod-only)';

      if (MOD_ONLY_SUBCOMMANDS.has(sub) && !isModOrAbove(userLevel)) {
        await reply('Only mods can do that.');
        return { ok: true };
      }

      if (sub === '') {
        const position = await repo.getQueuePosition(
          db,
          context.event.platform,
          context.event.source.userId,
        );
        if (position === null) {
          await reply(
            `${context.event.source.username}, you're not in the queue. Type !join to get in line.`,
          );
        } else {
          await reply(
            `${context.event.source.username}, you're at position ${position} in the queue.`,
          );
        }
        return { ok: true };
      }

      if (sub === 'list') {
        const entries = await repo.listQueue(db);
        if (entries.length === 0) {
          await reply('The queue is empty.');
          return { ok: true };
        }
        const summary = entries.map((e, i) => `${i + 1}. ${e.displayName ?? e.username}`).join(' ');
        await reply(`Queue: ${summary}`);
        return { ok: true };
      }

      if (sub === 'next') {
        const next = await repo.popNextInQueue(db);
        if (!next) {
          await reply('The queue is empty.');
          return { ok: true };
        }
        await notifyQueueOverlay({});
        await reply(`Up next: ${next.displayName ?? next.username}!`);
        return { ok: true, output: { username: next.username } };
      }

      if (sub === 'remove') {
        const username = args[1];
        if (!username) {
          await reply(usage);
          return { ok: true };
        }
        const removed = await repo.removeFromQueue(db, username);
        if (removed.length === 0) {
          await reply(`${username} isn't in the queue.`);
          return { ok: true };
        }
        await notifyQueueOverlay({});
        await reply(`Removed ${username} from the queue.`);
        return { ok: true };
      }

      if (sub === 'clear') {
        await repo.clearQueue(db);
        await notifyQueueOverlay({});
        await reply('Queue cleared.');
        return { ok: true };
      }

      if (sub === 'max') {
        const raw = args[1];
        const maxSize = Number(raw);
        if (!raw || !Number.isFinite(maxSize) || maxSize <= 0) {
          await reply('Usage: !queue max <n> — n must be a positive number.');
          return { ok: true };
        }
        await repo.updateQueueConfig(db, { maxSize: Math.floor(maxSize) });
        await reply(`Queue max size set to ${Math.floor(maxSize)}.`);
        return { ok: true };
      }

      await reply(usage);
      return { ok: true };
    },
  });
}
