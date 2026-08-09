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
import { recordAutomodAction, type UserLevel } from '@streamtool/shared';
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

/** A Twitch/IRC-style mIRC color-control byte (0x03) or a run of 5+ identical non-alphanumeric
 * characters — the two things "color spam" plausibly means in a text-only chat message (actual
 * colored text is a platform/client rendering feature, not something in the raw message payload
 * this codebase ever sees; a repeated-symbol run is the closest analogue actually detectable
 * here). Kept intentionally simple — see this file's own top comment: the real complexity D3
 * anticipated is the AI-assisted layer, which already exists separately, not this heuristic. */
const COLOR_CONTROL_BYTE = '\u0003';
const REPEATED_SYMBOL_RUN = /(\W)\1{4,}/;
// Any single character (not just \W like REPEATED_SYMBOL_RUN above) repeated 2+ times in a row —
// the run LENGTH itself is compared against a rule's configured threshold below, rather than
// baking a fixed count into the regex, since 'repeated_chars' thresholds are streamer-configurable.
const REPEATED_ANY_CHAR_RUN = /(.)\1+/g;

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

/** Fraction of a-zA-Z letters in the message that are uppercase — used by 'caps_spam'. Matches
 * 'symbol_spam''s nonAlphanumericFraction shape (a 0-1 fraction compared against a threshold)
 * but counts uppercase letters among all letters instead of non-alphanumeric chars among all
 * chars, since "ALL CAPS" spam is conventionally measured against how much of the text is
 * lettered at all (a message that's mostly numbers/punctuation with a couple of capital letters
 * shouldn't trip a caps filter). */
function capsFraction(text: string): number {
  const letters = text.match(/[a-zA-Z]/g);
  if (!letters || letters.length === 0) return 0;
  const upper = text.match(/[A-Z]/g)?.length ?? 0;
  return upper / letters.length;
}

/** Longest run of any single repeated character in the message (e.g. "sooooo" -> 5, "!!!" -> 3).
 * Used by 'repeated_chars', distinct from 'symbol_spam'/'color_spam''s overall-density checks —
 * this is specifically about one character hammered in a row, the thing SogeBot calls "spam". */
function longestRepeatedCharRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(REPEATED_ANY_CHAR_RUN)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

/** Best-effort count of Twitch emote references in a message.
 *
 * If the inbound chat.message event carries real emote data (Twitch's own `emoteOffsets` field —
 * see packages/twitch/src/chat.ts's handleMessage, which populates `event.data.emoteOffsets` as a
 * `Record<emoteId, string[]>` of character-position offsets per distinct emote used), this counts
 * every individual emote occurrence from that — an accurate count, Twitch-only (YouTube/TikTok
 * chat.message events never populate this field, so this rule type is effectively a no-op there).
 *
 * When that data isn't present (YouTube, TikTok, or any future connector that doesn't populate
 * emoteOffsets), this falls back to a ROUGH, INACCURATE heuristic: counting words that look like a
 * Twitch emote code shape (an uppercase letter followed by lowercase, e.g. "Kappa", "PogChamp",
 * or camelCase like "cmonBruh"). This heuristic WILL both over- and under-count real emote usage
 * (it can't tell an emote apart from an ordinary capitalized word, and it can't see multi-word or
 * numeric-suffixed emote codes) — it exists so 'emote_spam' does *something* out of the box on
 * every platform rather than being silently inert, not because it's a reliable signal. Wiring
 * real emote data for YouTube/TikTok is future work; see this function's own history for context.
 */
function countEmoteReferences(text: string, emoteOffsets: unknown): number {
  if (emoteOffsets && typeof emoteOffsets === 'object') {
    let total = 0;
    for (const positions of Object.values(emoteOffsets as Record<string, unknown>)) {
      if (Array.isArray(positions)) total += positions.length;
    }
    if (total > 0) return total;
  }
  // Fallback heuristic — see this function's doc comment above for its known inaccuracy.
  const words = text.split(/\s+/).filter(Boolean);
  return words.filter((w) => /^[A-Z][a-z]+([A-Z][a-z]*)*$/.test(w)).length;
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
  emoteOffsets?: unknown,
): AutomodRule | null {
  const rank = USER_LEVEL_RANK[userLevel] ?? 0;
  for (const rule of rules) {
    if (rank >= USER_LEVEL_RANK[rule.exemptAtLevel]) continue; // this user is exempt from this rule
    if (rule.ruleType === 'word') {
      if (rule.pattern && text.toLowerCase().includes(rule.pattern.toLowerCase())) return rule;
    } else if (rule.ruleType === 'symbol_spam') {
      if (text.length < (rule.minLength ?? 15)) continue;
      const threshold = rule.threshold ?? 0.5;
      if (nonAlphanumericFraction(text) >= threshold) return rule;
    } else if (rule.ruleType === 'color_spam') {
      const threshold = rule.threshold ?? 0.5;
      if (colorSpamFraction(text) >= threshold) return rule;
    } else if (rule.ruleType === 'caps_spam') {
      if (text.length < (rule.minLength ?? 15)) continue;
      const threshold = rule.threshold ?? 0.5;
      if (capsFraction(text) >= threshold) return rule;
    } else if (rule.ruleType === 'longmessage') {
      const threshold = rule.threshold ?? 300;
      if (text.length > threshold) return rule;
    } else if (rule.ruleType === 'repeated_chars') {
      if (text.length < (rule.minLength ?? 15)) continue;
      const threshold = rule.threshold ?? 10;
      if (longestRepeatedCharRun(text) >= threshold) return rule;
    } else if (rule.ruleType === 'emote_spam') {
      const threshold = rule.threshold ?? 15;
      if (countEmoteReferences(text, emoteOffsets) > threshold) return rule;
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

      const emoteOffsets = (event.data as { emoteOffsets?: unknown } | undefined)?.emoteOffsets;
      const tripped = findTrippedRule(text, rules, userLevel, emoteOffsets);
      if (!tripped) return { ok: true };

      const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
      const target = CONNECTOR_BY_PLATFORM[event.platform];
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
        '"<minLength>,<threshold>" (e.g. "15,50") as the value.';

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
          if (!Number.isFinite(minLength) || minLength <= 0 || !Number.isFinite(threshold)) {
            await reply(`Value for ${ruleType} must be "<minLength>,<threshold>" (e.g. "15,50").`);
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
