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
    const rules = [rule({ ruleType: 'symbol_spam', threshold: 0.5 })];
    expect(findTrippedRule('!!!!!!!!!!', rules, 'everyone')).toBe(rules[0]);
    expect(findTrippedRule('hello there friend', rules, 'everyone')).toBeNull();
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
});
