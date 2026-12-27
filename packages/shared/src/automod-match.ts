/**
 * The automod matching itself, shared so overlays can respect the same rules before viewer text
 * goes on screen. core's automod.check acts on a match; see its builtin/automod.ts.
 */
import type { UserLevel } from './types.js';

export type AutomodRuleType =
  | 'word'
  | 'symbol_spam'
  | 'color_spam'
  | 'caps_spam'
  | 'longmessage'
  | 'repeated_chars'
  | 'emote_spam';

export interface MatchableRule {
  ruleType: string;
  pattern: string | null;
  threshold: number | null;
  minLength: number | null;
  exemptAtLevel: string;
}

const LEVEL_RANK: Record<string, number> = {
  everyone: 0,
  follower: 1,
  subscriber: 2,
  vip: 3,
  moderator: 4,
  broadcaster: 5,
};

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
export function findTrippedRule<R extends MatchableRule>(
  text: string,
  rules: R[],
  userLevel: UserLevel,
  emoteOffsets?: unknown,
): R | null {
  const rank = LEVEL_RANK[userLevel] ?? 0;
  for (const rule of rules) {
    if (rank >= LEVEL_RANK[rule.exemptAtLevel]) continue; // this user is exempt from this rule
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
