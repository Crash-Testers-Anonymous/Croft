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
 * Design per the 2026-08-06 Q&A: rule-based at launch (word/symbol-spam/color-spam), per-rule
 * action, tier-based
 * exemption (not just mod/broadcaster), dual config surface (dashboard + chat commands, the
 * latter mod-only). The AI-assisted evasion-detection half of D3 already existed before this
 * work (packages/ai/src/moderation.ts's runModerationAssist, default-off per-persona
 * `triggerConfig.moderationAssist` toggle, publishes `moderation.flag` for a streamer's own
 * Action to act on) — this module is the missing rule-engine half, not a replacement for it.
 */
import { findTrippedRule, recordAutomodAction, type UserLevel } from '@streamtool/shared';
import { publishCommand } from '../../redis.js';
import type { AutomodAction, AutomodRuleType } from '../../repo/automod.js';
import * as repo from '../../repo.js';
import { moderationConnector } from '../platform-targets.js';
import { registerActionStep } from '../registry.js';
import {
  type BuiltinStepDeps,
  chatMessageText,
  commandArgs,
  manifest,
  sendChatMessage,
} from './shared.js';

export { findTrippedRule };

const VALID_RULE_TYPES: AutomodRuleType[] = [
  'word',
  'symbol_spam',
  'color_spam',
  'caps_spam',
  'longmessage',
  'repeated_chars',
  'emote_spam',
];
// Rule types whose single value-argument in `!automod add` is a comma-separated
// "minLength,threshold" pair rather than a lone number/pattern — see registerAutomodSteps'
// automod.manage 'add' handling below.
const TWO_PARAM_RULE_TYPES: AutomodRuleType[] = ['caps_spam', 'repeated_chars'];
// Rule types whose threshold is a 0-1 fraction of the message (vs. a plain count, like
// 'longmessage''s char limit, 'repeated_chars''s run length, or 'emote_spam''s emote count).
const FRACTION_RULE_TYPES: AutomodRuleType[] = ['symbol_spam', 'color_spam', 'caps_spam'];
const VALID_ACTIONS: AutomodAction[] = ['warn', 'delete', 'timeout'];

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

      const emoteOffsets = (event.data as { emoteOffsets?: unknown } | undefined)?.emoteOffsets;
      const tripped = findTrippedRule(text, rules, userLevel, emoteOffsets);
      if (!tripped) return { ok: true };

      const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
      const target = moderationConnector(event.platform);
      const username = event.source.username;

      // A 'warn' rule's only action IS the warning — no threshold/counter logic needed, it
      // always just tells the user off.
      if (tripped.action === 'warn') {
        await sendChatMessage(
          publisher,
          undefined,
          event,
          `${username}, that message violated the "${tripped.name}" rule.`,
        );
        recordAutomodAction(tripped.name, 'warn');
        return {
          ok: true,
          output: { ruleId: tripped.id, ruleName: tripped.name, action: tripped.action },
        };
      }

      // For delete/timeout rules: gate the real action behind a configurable number of warnings
      // first (default 3, 1-hour decay per user) — see repo/automod.ts's recordAutomodWarning/
      // clearAutomodWarnings and repo/settings.ts's getAutomodWarningSettings.
      const { warningsAllowed } = await repo.getAutomodWarningSettings(db);
      const warningCount = await repo.recordAutomodWarning(
        publisher,
        event.platform,
        event.source.userId,
      );

      if (warningCount < warningsAllowed) {
        await sendChatMessage(
          publisher,
          undefined,
          event,
          `${username}, warning ${warningCount}/${warningsAllowed}: that message violated the "${tripped.name}" rule.`,
        );
        return {
          ok: true,
          output: { ruleId: tripped.id, ruleName: tripped.name, action: 'warn', warningCount },
        };
      }

      // Threshold reached — take the real configured action and reset this user's count.
      if (target && messageId) {
        await publishCommand(publisher, {
          target,
          type: 'mod.delete_message',
          payload: { messageId: String(messageId) },
        });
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
      recordAutomodAction(tripped.name, tripped.action);
      await repo.clearAutomodWarnings(publisher, event.platform, event.source.userId);

      await sendChatMessage(
        publisher,
        undefined,
        event,
        `${username}, that message violated the "${tripped.name}" rule.`,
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
        'Usage: !automod add <name> <word|symbol_spam|color_spam|caps_spam|longmessage|repeated_chars|emote_spam> ' +
        '<pattern-or-threshold-or-minLength,threshold> [warn|delete|timeout] | remove <name> | ' +
        'list | enable <name> | disable <name>. For caps_spam/repeated_chars, pass ' +
        '"<minLength>,<threshold>" as the value: caps_spam 15,0.5 (half capitals), repeated_chars 15,10.';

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
        } else if (TWO_PARAM_RULE_TYPES.includes(ruleType)) {
          const [minLengthRaw, thresholdRaw] = valueRaw.split(',');
          const minLength = Number(minLengthRaw);
          const threshold = Number(thresholdRaw);
          if (
            !Number.isFinite(minLength) ||
            minLength <= 0 ||
            !(threshold > 0) ||
            (ruleType === 'caps_spam' && threshold > 1)
          ) {
            await reply(
              `Value for ${ruleType} must be "<minLength>,<threshold>", for example ${ruleType === 'caps_spam' ? '15,0.5' : '15,10'}.`,
            );
            return { ok: true };
          }
          await repo.createAutomodRule(db, { name, ruleType, minLength, threshold, action });
        } else {
          const threshold = Number(valueRaw);
          const isFraction = FRACTION_RULE_TYPES.includes(ruleType);
          if (!Number.isFinite(threshold) || threshold <= 0 || (isFraction && threshold > 1)) {
            await reply(
              isFraction
                ? `Threshold for ${ruleType} must be a number between 0 and 1.`
                : `Threshold for ${ruleType} must be a positive number.`,
            );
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
