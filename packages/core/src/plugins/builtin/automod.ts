/**
 * Auto-moderation rule engine (Tier 3 D3) — the general rule engine `chat.link_guard` (bare-URL
 * detection, packages/core/src/plugins/builtin/chat.ts) explicitly deferred to this item. Two
 * action steps:
 *
 *   `automod.check`  — fires on every chat.message (seeded via migration, same "fires
 *                       unconditionally, not a !command" pattern chat.link_guard already uses),
 *                       evaluates every enabled automod_rules row against the message, and takes
 *                       the configured action (warn/delete/timeout) on the first rule that trips.
 *   `automod.manage` — `!automod add|remove|list|enable|disable` (mod-only, same shape as
 *                       command.manage.ts), lets a streamer manage rules entirely from chat as an
 *                       alternative to the dashboard's Auto-Moderation page.
 *
 * Design per the 2026-08-06 Q&A (recovered into STREAMER_FEATURE_BACKLOG.md's D3 entry
 * 2026-08-07): rule-based at launch (word/symbol-spam/color-spam), per-rule action, tier-based
 * exemption (not just mod/broadcaster), dual config surface (dashboard + chat commands, the
 * latter mod-only). The AI-assisted evasion-detection half of D3 already existed before this
 * work (packages/ai/src/moderation.ts's runModerationAssist, default-off per-persona
 * `triggerConfig.moderationAssist` toggle, publishes `moderation.flag` for a streamer's own
 * Action to act on) — this module is the missing rule-engine half, not a replacement for it.
 */
import type { UserLevel } from '@streamtool/shared';
import { USER_LEVEL_RANK } from '../../conditions.js';
import { publishCommand } from '../../redis.js';
import type { AutomodAction, AutomodRule, AutomodRuleType } from '../../repo/automod.js';
import * as repo from '../../repo.js';
import { CONNECTOR_BY_PLATFORM } from '../platform-targets.js';
import { registerActionStep } from '../registry.js';
import {
  type BuiltinStepDeps,
  chatMessageText,
  commandArgs,
  manifest,
  sendChatMessage,
} from './shared.js';

const VALID_RULE_TYPES: AutomodRuleType[] = ['word', 'symbol_spam', 'color_spam'];
const VALID_ACTIONS: AutomodAction[] = ['warn', 'delete', 'timeout'];

/** A Twitch/IRC-style mIRC color-control byte (0x03) or a run of 5+ identical non-alphanumeric
 * characters — the two things "color spam" plausibly means in a text-only chat message (actual
 * colored text is a platform/client rendering feature, not something in the raw message payload
 * this codebase ever sees; a repeated-symbol run is the closest analogue actually detectable
 * here). Kept intentionally simple — see this file's own top comment: the real complexity D3
 * anticipated is the AI-assisted layer, which already exists separately, not this heuristic. */
const COLOR_CONTROL_BYTE = '\u0003';
const REPEATED_SYMBOL_RUN = /(\W)\1{4,}/;

function nonAlphanumericFraction(text: string): number {
  if (text.length === 0) return 0;
  const nonAlnum = text.replace(/[a-zA-Z0-9\s]/g, '').length;
  return nonAlnum / text.length;
}

function colorSpamFraction(text: string): number {
  if (text.length === 0) return 0;
  const controlBytes = text.split(COLOR_CONTROL_BYTE).length - 1;
  const hasRepeatedRun = REPEATED_SYMBOL_RUN.test(text);
  return controlBytes > 0 || hasRepeatedRun ? 1 : 0;
}

/** Returns the first enabled rule this message trips, or null. Rules are evaluated in id order
 * (list order from getEnabledAutomodRules) — the first match wins rather than collecting every
 * match, since only one action can be taken per message and "first configured rule" is a simple,
 * predictable precedence a streamer can reason about by reordering isn't even needed for (rules
 * aren't reorderable in this schema; id order = creation order). */
export function findTrippedRule(
  text: string,
  rules: AutomodRule[],
  userLevel: UserLevel,
): AutomodRule | null {
  const rank = USER_LEVEL_RANK[userLevel] ?? 0;
  for (const rule of rules) {
    if (rank >= USER_LEVEL_RANK[rule.exemptAtLevel]) continue; // this user is exempt from this rule
    if (rule.ruleType === 'word') {
      if (rule.pattern && text.toLowerCase().includes(rule.pattern.toLowerCase())) return rule;
    } else if (rule.ruleType === 'symbol_spam') {
      const threshold = rule.threshold ?? 0.5;
      if (nonAlphanumericFraction(text) >= threshold) return rule;
    } else if (rule.ruleType === 'color_spam') {
      const threshold = rule.threshold ?? 0.5;
      if (colorSpamFraction(text) >= threshold) return rule;
    }
  }
  return null;
}

export function registerAutomodSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('automod.check'), {
    type: 'automod.check',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const text = chatMessageText(event);
      if (!text.trim()) return { ok: true };

      const userLevel =
        (event.data as { userLevel?: UserLevel } | undefined)?.userLevel ?? 'everyone';
      // Broadcaster/streamer messages are never subject to their own automod rules, regardless
      // of a rule's configured exemption level — matches chat.link_guard's existing floor.
      if (userLevel === 'broadcaster') return { ok: true };

      const rules = await repo.getEnabledAutomodRules(db);
      if (rules.length === 0) return { ok: true };

      const tripped = findTrippedRule(text, rules, userLevel);
      if (!tripped) return { ok: true };

      const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
      const target = CONNECTOR_BY_PLATFORM[event.platform];

      if (tripped.action === 'delete' || tripped.action === 'timeout') {
        if (target && messageId) {
          await publishCommand(publisher, {
            target,
            type: 'mod.delete_message',
            payload: { messageId: String(messageId) },
          });
        }
      }
      if (tripped.action === 'timeout' && target) {
        await publishCommand(publisher, {
          target,
          type: 'mod.timeout',
          payload: {
            userId: event.source.userId,
            durationSeconds: tripped.timeoutSeconds,
            reason: `automod: ${tripped.name}`,
          },
        });
      }

      await sendChatMessage(
        publisher,
        undefined,
        event,
        `${event.source.username}, that message violated the "${tripped.name}" rule.`,
      );
      return {
        ok: true,
        output: { ruleId: tripped.id, ruleName: tripped.name, action: tripped.action },
      };
    },
  });

  registerActionStep(manifest('automod.manage'), {
    type: 'automod.manage',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);
      const sub = (args[0] ?? '').toLowerCase();
      const usage =
        'Usage: !automod add <name> <word|symbol_spam|color_spam> <pattern-or-threshold> ' +
        '[warn|delete|timeout] | remove <name> | list | enable <name> | disable <name>';

      if (sub === 'add') {
        const name = args[1];
        const ruleType = (args[2] ?? '').toLowerCase() as AutomodRuleType;
        const valueRaw = args[3];
        const action = ((args[4] ?? 'warn').toLowerCase() as AutomodAction) || 'warn';
        if (!name || !VALID_RULE_TYPES.includes(ruleType) || !valueRaw) {
          await reply(usage);
          return { ok: true };
        }
        if (!VALID_ACTIONS.includes(action)) {
          await reply(`Action must be one of: ${VALID_ACTIONS.join(', ')}.`);
          return { ok: true };
        }
        const existing = await repo.getAutomodRuleByName(db, name);
        if (existing) {
          await reply(`A rule named "${name}" already exists.`);
          return { ok: true };
        }
        if (ruleType === 'word') {
          await repo.createAutomodRule(db, { name, ruleType, pattern: valueRaw, action });
        } else {
          const threshold = Number(valueRaw);
          if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
            await reply(`Threshold for ${ruleType} must be a number between 0 and 1.`);
            return { ok: true };
          }
          await repo.createAutomodRule(db, { name, ruleType, threshold, action });
        }
        await reply(`Added automod rule "${name}".`);
        return { ok: true };
      }

      if (sub === 'remove' || sub === 'delete') {
        const name = args[1];
        if (!name) {
          await reply(usage);
          return { ok: true };
        }
        const existing = await repo.getAutomodRuleByName(db, name);
        if (!existing) {
          await reply(`No automod rule named "${name}".`);
          return { ok: true };
        }
        await repo.deleteAutomodRule(db, existing.id);
        await reply(`Removed automod rule "${name}".`);
        return { ok: true };
      }

      if (sub === 'enable' || sub === 'disable') {
        const name = args[1];
        if (!name) {
          await reply(usage);
          return { ok: true };
        }
        const existing = await repo.getAutomodRuleByName(db, name);
        if (!existing) {
          await reply(`No automod rule named "${name}".`);
          return { ok: true };
        }
        await repo.setAutomodRuleEnabled(db, existing.id, sub === 'enable');
        await reply(`Automod rule "${name}" ${sub === 'enable' ? 'enabled' : 'disabled'}.`);
        return { ok: true };
      }

      if (sub === 'list' || sub === '') {
        const rules = await repo.listAutomodRules(db);
        if (rules.length === 0) {
          await reply('No automod rules configured.');
          return { ok: true };
        }
        const summary = rules
          .map((r) => `${r.name}(${r.ruleType}/${r.action}${r.enabled ? '' : ',off'})`)
          .join(' ');
        await reply(`Automod rules: ${summary}`);
        return { ok: true };
      }

      await reply(usage);
      return { ok: true };
    },
  });
}
