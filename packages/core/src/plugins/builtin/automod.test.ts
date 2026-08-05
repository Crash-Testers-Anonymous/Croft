import type { UserLevel } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import type { AutomodRule } from '../../repo/automod.js';
import { findTrippedRule } from './automod.js';

function rule(overrides: Partial<AutomodRule> = {}): AutomodRule {
  return {
    id: 1,
    name: 'test-rule',
    ruleType: 'word',
    pattern: null,
    threshold: null,
    minLength: null,
    action: 'warn',
    timeoutSeconds: 600,
    exemptAtLevel: 'moderator',
    enabled: true,
    ...overrides,
  };
}

describe('findTrippedRule', () => {
  it('matches a word rule case-insensitively as a substring', () => {
    const rules = [rule({ ruleType: 'word', pattern: 'badword' })];
    expect(findTrippedRule('this has a BadWord in it', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('nothing here', rules, 'everyone')).toBeNull();
  });

  it('does not apply a rule to a user at or above its exemption level', () => {
    const rules = [rule({ ruleType: 'word', pattern: 'spam', exemptAtLevel: 'subscriber' })];
    expect(findTrippedRule('spam message', rules, 'subscriber')).toBeNull();
    expect(findTrippedRule('spam message', rules, 'vip')).toBeNull();
    expect(findTrippedRule('spam message', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('spam message', rules, 'follower')).toBe(rules[0]);
  });

  it('trips a symbol_spam rule once the non-alphanumeric fraction meets the threshold', () => {
    const rules = [rule({ ruleType: 'symbol_spam', threshold: 0.5, minLength: 5 })];
    expect(findTrippedRule('!!!!!!!!!!', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('hello there friend', rules, 'everyone')).toBeNull();
  });

  it('does not evaluate a symbol_spam rule below its minLength', () => {
    const rules = [rule({ ruleType: 'symbol_spam', threshold: 0.5, minLength: 15 })];
    expect(findTrippedRule('!!!!!!!!!!', rules, 'everyone')).toBeNull();
  });

  it('trips a color_spam rule on a repeated-symbol run', () => {
    const rules = [rule({ ruleType: 'color_spam', threshold: 0.5 })];
    expect(findTrippedRule('woooooooow~~~~~', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('normal message', rules, 'everyone')).toBeNull();
  });

  it('trips a color_spam rule on a raw mIRC color-control byte', () => {
    const rules = [rule({ ruleType: 'color_spam', threshold: 0.5 })];
    expect(findTrippedRule('hi\u0003there', rules, 'everyone')).toBe(rules[0]);
  });

  it('returns the first tripped rule in list order, not every match', () => {
    const rules = [
      rule({ id: 1, ruleType: 'word', pattern: 'foo' }),
      rule({ id: 2, ruleType: 'word', pattern: 'bar' }),
    ];
    expect(findTrippedRule('foo and bar', rules, 'everyone')).toBe(rules[0]);
  });

  it('ignores a disabled rule the caller forgot to filter (defensive — getEnabledAutomodRules should already filter)', () => {
    // findTrippedRule itself doesn't check `enabled` — that's getEnabledAutomodRules's job. This
    // documents that expectation rather than silently relying on callers to always remember it.
    const rules: AutomodRule[] = [rule({ ruleType: 'word', pattern: 'x', enabled: false })];
    expect(findTrippedRule('x', rules, 'everyone')).toBe(rules[0]);
  });

  it('returns null when no rules are configured', () => {
    expect(findTrippedRule('anything', [], 'everyone')).toBeNull();
  });

  it('exempts broadcaster/moderator via the default exemptAtLevel', () => {
    const rules = [rule({ ruleType: 'word', pattern: 'x' })]; // default exemptAtLevel: 'moderator'
    const levels: UserLevel[] = ['moderator', 'broadcaster'];
    for (const level of levels) {
      expect(findTrippedRule('x', rules, level)).toBeNull();
    }
  });

  it('trips a caps_spam rule once the uppercase-letter fraction meets the threshold', () => {
    const rules = [rule({ ruleType: 'caps_spam', threshold: 0.5, minLength: 15 })];
    expect(findTrippedRule('THIS IS ALL CAPS TEXT', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('this is all lowercase text', rules, 'everyone')).toBeNull();
  });

  it('does not evaluate a caps_spam rule below its minLength', () => {
    const rules = [rule({ ruleType: 'caps_spam', threshold: 0.5, minLength: 15 })];
    expect(findTrippedRule('YELL', rules, 'everyone')).toBeNull();
  });

  it('trips a longmessage rule once the character count exceeds the threshold', () => {
    const rules = [rule({ ruleType: 'longmessage', threshold: 20 })];
    expect(findTrippedRule('a'.repeat(21), rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('a'.repeat(20), rules, 'everyone')).toBeNull();
  });

  it('trips a repeated_chars rule once a single character repeats threshold times in a row', () => {
    const rules = [rule({ ruleType: 'repeated_chars', threshold: 10, minLength: 15 })];
    expect(findTrippedRule(`hello ${'a'.repeat(10)}`, rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule(`hello ${'a'.repeat(9)} there`, rules, 'everyone')).toBeNull();
  });

  it('repeated_chars matches any character, not just non-alphanumeric like color_spam', () => {
    const rules = [rule({ ruleType: 'repeated_chars', threshold: 5, minLength: 15 })];
    expect(findTrippedRule('word: 1111122222 more text', rules, 'everyone')).toBe(rules[0]);
  });

  it('does not evaluate a repeated_chars rule below its minLength', () => {
    const rules = [rule({ ruleType: 'repeated_chars', threshold: 10, minLength: 15 })];
    expect(findTrippedRule('a'.repeat(10), rules, 'everyone')).toBeNull();
  });

  it('trips an emote_spam rule using real emoteOffsets data when present', () => {
    const rules = [rule({ ruleType: 'emote_spam', threshold: 2 })];
    const emoteOffsets = { emote1: ['0-4'], emote2: ['6-10'], emote3: ['12-16'] };
    expect(findTrippedRule('a b c', rules, 'everyone', emoteOffsets)).toBe(rules[0]);
    expect(findTrippedRule('a b', rules, 'everyone', { emote1: ['0-4'] })).toBeNull();
  });

  it('falls back to a rough emote-shape heuristic for emote_spam when no emoteOffsets are present', () => {
    const rules = [rule({ ruleType: 'emote_spam', threshold: 2 })];
    // 3 "emote-shaped" words (Kappa-style capitalized) with no real emote data supplied.
    expect(findTrippedRule('Kappa PogChamp BibleThump plain text', rules, 'everyone')).toBe(
      rules[0],
    );
    expect(findTrippedRule('just plain lowercase text', rules, 'everyone')).toBeNull();
  });
});
