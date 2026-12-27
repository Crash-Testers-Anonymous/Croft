/**
 * Control-flow steps (random, action.run), the rotating message, and mark-the-moment. `random` and
 * `action.run` only decide what should run; the executor runs it (it owns loop protection).
 */
import { integrations, platformAccounts, timerRules } from '@streamtool/db';
import type { ActionStepContext, Platform } from '@streamtool/shared';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { parseBranches, pickBranch } from '../../engine/flow.js';
import { momentDescription, planMoment } from '../../engine/moment.js';
import { publishCommand } from '../../redis.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

/** Platforms whose connector can post in chat. TikTok has no way to send. */
export const ROTATE_PLATFORMS = ['twitch', 'youtube', 'kick'] as const;

export function registerFlowSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('random'), {
    type: 'random',
    schema: {
      type: 'object',
      properties: {
        branches: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              weight: { type: 'number' },
              label: { type: 'string' },
              steps: { type: 'array' },
            },
          },
        },
      },
    },
    async execute(_context: ActionStepContext, params) {
      const branches = parseBranches(params.branches);
      const index = pickBranch(branches, Math.random());
      if (index < 0) return { ok: false, error: 'random step has no branch with a weight above 0' };
      const branch = branches[index];
      return {
        ok: true,
        output: {
          steps: branch.steps,
          branch: index,
          note: `picked ${branch.label || `branch ${index + 1}`}`,
        },
      };
    },
  });

  registerActionStep(manifest('action.run'), {
    type: 'action.run',
    schema: { type: 'object', properties: { actionId: { type: 'number' } } },
    async execute(_context: ActionStepContext, params) {
      const actionId = Number(params.actionId);
      if (!Number.isInteger(actionId) || actionId <= 0) {
        return { ok: false, error: 'action.run needs the id of the action to run' };
      }
      return { ok: true, output: { actionId } };
    },
  });

  registerActionStep(manifest('chat.rotate'), {
    type: 'chat.rotate',
    schema: {
      type: 'object',
      properties: {
        messages: { type: 'array', items: { type: 'string' } },
        platform: { type: 'string' },
        _actionId: { type: 'number' },
        _step: { type: 'string' },
      },
    },
    async execute(context: ActionStepContext, params) {
      const messages = Array.isArray(params.messages)
        ? params.messages.map((m) => String(m).trim()).filter(Boolean)
        : [];
      const listId = Number(params._actionId);
      if (messages.length === 0) return { ok: false, error: 'chat.rotate has no messages' };
      // Each step keeps its own place in its list, stored so it survives a restart.
      const step = String(params._step ?? '0');
      const next = sql`coalesce((${timerRules.rotations} ->> ${step}::text)::int, 0) + 1`;
      const [row] = await db
        .insert(timerRules)
        .values({ actionId: listId, rotations: { [step]: 1 } })
        .onConflictDoUpdate({
          target: timerRules.actionId,
          set: {
            rotations: sql`jsonb_set(${timerRules.rotations}, ARRAY[${step}::text], to_jsonb(${next}))`,
          },
        })
        .returning({ rotations: timerRules.rotations });
      const message = messages[(row.rotations[step] - 1) % messages.length];

      // A timer has no platform of its own, so its default is everywhere that can post.
      const wanted = (params.platform ?? context.event.platform) as Platform | 'all';
      const targets =
        wanted === 'all' || wanted === 'internal' ? ROTATE_PLATFORMS : ([wanted] as const);
      for (const target of targets) {
        if (target === 'kick') {
          await publishCommand(publisher, {
            target: 'kick',
            type: 'chat.send',
            payload: { message },
          });
        } else {
          await sendChatMessage(publisher, target, context.event, message);
        }
      }
      return { ok: true, output: { note: `sent: ${message}` } };
    },
  });

  registerActionStep(manifest('moment.mark'), {
    type: 'moment.mark',
    schema: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        marker: { type: 'boolean' },
        chapter: { type: 'boolean' },
        replay: { type: 'boolean' },
        clip: { type: 'boolean' },
        discordWebhook: { type: 'string' },
        discordPurpose: { type: 'string' },
      },
    },
    async execute(context: ActionStepContext, params) {
      const twitch = await db
        .select({ id: platformAccounts.id })
        .from(platformAccounts)
        .where(
          and(
            eq(platformAccounts.platform, 'twitch'),
            eq(platformAccounts.role, 'streamer'),
            eq(platformAccounts.enabled, true),
            isNotNull(platformAccounts.connectedAt),
          ),
        );
      const rows = await db
        .select()
        .from(integrations)
        .where(inArray(integrations.name, ['obs', 'discord']));
      const discord = rows.find((r) => r.name === 'discord');
      const channels = (discord?.config as { channels?: { purpose?: string }[] } | undefined)
        ?.channels;
      const { commands, skipped } = planMoment(
        params,
        momentDescription(params.description, commandArgs(context.event)),
        {
          twitch: twitch.length > 0,
          obs: rows.some((r) => r.name === 'obs' && r.enabled),
          discord: discord?.enabled ?? false,
          discordPurposes: (channels ?? []).map((c) => String(c.purpose)),
        },
      );
      for (const { part, target, type, payload } of commands) {
        await publishCommand(publisher, {
          target,
          type,
          payload: { ...payload, _runId: params._runId, _part: part },
        });
      }
      const note = [
        `asked for: ${commands.map((c) => c.part).join(', ') || 'nothing'}`,
        ...(skipped.length ? [`skipped: ${skipped.join('; ')}`] : []),
      ].join(' · ');
      if (commands.length === 0) return { ok: false, error: note };
      return { ok: true, output: { note } };
    },
  });
}
