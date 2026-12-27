/**
 * `!command add/edit/remove/cooldown/permission/enable/disable` — lets a streamer manage simple
 * text-reply commands entirely from chat. Split out of what used to be one 1,200+-line
 * builtin.ts — see this directory's own index.ts for the split rationale. Kept in its own file
 * (rather than folded into chat.ts) since it's the one builtin step that writes directly to the
 * actions/triggers/action_steps tables rather than going through repo.ts, and is meaningfully
 * larger/more complex than every other single step.
 */
import { actionSteps, actions, triggers } from '@streamtool/db';
import type { UserLevel } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { deriveCommandInfo } from '../../commands.js';
import { publishActionsChanged } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import {
  type BuiltinStepDeps,
  buildCommandConditionTree,
  commandArgs,
  manifest,
  sendChatMessage,
  VALID_USER_LEVELS,
  withUpdatedPermission,
} from './shared.js';

export function registerCommandManageStep(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  // Mod-only. Mirrors packages/dashboard/lib/actions-core.ts's createSimpleReplyCommand/
  // saveChatCommandTrigger, but runs in-process against the same tables http.ts's /actions*
  // routes use (no HTTP round trip) since this executes inside core itself. Deliberately
  // restricted to commands this feature itself created (a single chat.send step) for edit/remove
  // — a mod chat-editing/deleting a complex multi-step dashboard-built action by accident would
  // be a bad surprise, so those are refused with a pointer to the dashboard instead of silently
  // mangled.
  registerActionStep(manifest('command.manage'), {
    type: 'command.manage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);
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
        const existing = await findCommand(name);
        if (existing) {
          await reply(
            existing.row.enabled
              ? `!${name} already exists.`
              : `!${name} already exists but is off. Turn it on with !command enable ${name}, or replace it by deleting that action on the dashboard and adding yours again.`,
          );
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
        await db.insert(actionSteps).values({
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
}
