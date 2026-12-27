import type { StreamEvent } from '@streamtool/shared';
import { exactPattern } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import {
  evaluateConditionTree,
  findDangerousRegexPatterns,
  isLikelyCatastrophicRegex,
} from './conditions.js';

function makeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u1', username: 'user1', displayName: 'User1' },
    data: { message: 'hello world' },
    ...overrides,
  };
}

const noopGetVariable = async () => undefined;

describe('evaluateConditionTree', () => {
  it('returns true with no condition tree', async () => {
    expect(
      await evaluateConditionTree(undefined, { event: makeEvent(), getVariable: noopGetVariable }),
    ).toBe(true);
  });

  it('AND requires every child to match', async () => {
    const tree = {
      kind: 'and' as const,
      children: [
        {
          kind: 'clause' as const,
          clause: { kind: 'eventType' as const, values: ['chat.message' as const] },
        },
        {
          kind: 'clause' as const,
          clause: { kind: 'platform' as const, values: ['twitch' as const] },
        },
      ],
    };
    expect(
      await evaluateConditionTree(tree, { event: makeEvent(), getVariable: noopGetVariable }),
    ).toBe(true);
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ platform: 'youtube' }),
        getVariable: noopGetVariable,
      }),
    ).toBe(false);
  });

  it('OR matches if any child matches, and is false — not true — with zero children', async () => {
    const orWithChildren = {
      kind: 'or' as const,
      children: [
        {
          kind: 'clause' as const,
          clause: { kind: 'platform' as const, values: ['youtube' as const] },
        },
        {
          kind: 'clause' as const,
          clause: { kind: 'platform' as const, values: ['twitch' as const] },
        },
      ],
    };
    expect(
      await evaluateConditionTree(orWithChildren, {
        event: makeEvent(),
        getVariable: noopGetVariable,
      }),
    ).toBe(true);

    const emptyOr = { kind: 'or' as const, children: [] };
    expect(
      await evaluateConditionTree(emptyOr, { event: makeEvent(), getVariable: noopGetVariable }),
    ).toBe(false);
  });

  it('keyword clause is case-insensitive and field-scoped', async () => {
    const tree = {
      kind: 'clause' as const,
      clause: { kind: 'keyword' as const, pattern: 'WORLD' },
    };
    expect(
      await evaluateConditionTree(tree, { event: makeEvent(), getVariable: noopGetVariable }),
    ).toBe(true);
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ data: { message: 'goodbye' } }),
        getVariable: noopGetVariable,
      }),
    ).toBe(false);
  });

  it('keyword clause reads the chat text Twitch/Kick publish under data.text', async () => {
    const tree = {
      kind: 'clause' as const,
      clause: { kind: 'keyword' as const, pattern: 'WORLD' },
    };
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ data: { text: 'hello world' } }),
        getVariable: noopGetVariable,
      }),
    ).toBe(true);
  });

  it('matches commands whole and reward titles by their own pattern, side by side', async () => {
    const command = (pattern: string) => ({
      kind: 'clause' as const,
      clause: { kind: 'keyword' as const, field: 'command', pattern },
    });
    const reward = {
      kind: 'clause' as const,
      clause: {
        kind: 'regex' as const,
        field: 'rewardTitle',
        pattern: exactPattern('Spin the wheel (big)'),
        flags: 'i',
      },
    };
    const matches = (tree: Parameters<typeof evaluateConditionTree>[0], data: object) =>
      evaluateConditionTree(tree, {
        event: makeEvent({ data: data as never }),
        getVariable: noopGetVariable,
      });
    expect(await matches(command('hug'), { command: 'HUG' })).toBe(true);
    expect(await matches(command('hug'), { command: 'hugs' })).toBe(false);
    expect(await matches(command('spin'), { command: 'spinner' })).toBe(false);
    expect(await matches(reward, { rewardTitle: 'spin the WHEEL (big)' })).toBe(true);
    expect(await matches(reward, { rewardTitle: 'Spin the wheel (big) twice' })).toBe(false);
    // A redemption is no command, and a command no redemption.
    expect(await matches(command('spin'), { rewardTitle: 'spin' })).toBe(false);
    expect(await matches(reward, { command: 'Spin the wheel (big)' })).toBe(false);
  });

  it('regex clause fails closed on a malformed pattern instead of throwing', async () => {
    const tree = {
      kind: 'clause' as const,
      clause: { kind: 'regex' as const, pattern: '(unterminated' },
    };
    expect(
      await evaluateConditionTree(tree, { event: makeEvent(), getVariable: noopGetVariable }),
    ).toBe(false);
  });

  it('regex clause matches against a bounded slice of the field, not runaway-length input', async () => {
    // The marker only appears past the 300-char cap (see MAX_REGEX_INPUT_LENGTH), preceded by
    // filler that contains no partial match on its own — so this proves the cap is enforced: it
    // would match against the untruncated string, and must NOT match against the bounded one.
    const message = `${'a'.repeat(400)}MARKER`;
    const tree = {
      kind: 'clause' as const,
      clause: { kind: 'regex' as const, pattern: 'MARKER$' },
    };
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ data: { message } }),
        getVariable: noopGetVariable,
      }),
    ).toBe(false);
  });

  it('userLevel clause ranks levels and defaults unknowns to everyone', async () => {
    const tree = {
      kind: 'clause' as const,
      clause: { kind: 'userLevel' as const, min: 'subscriber' as const },
    };
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ data: { userLevel: 'moderator' } }),
        getVariable: noopGetVariable,
      }),
    ).toBe(true);
    expect(
      await evaluateConditionTree(tree, {
        event: makeEvent({ data: {} }),
        getVariable: noopGetVariable,
      }),
    ).toBe(false);
  });

  it('variable clause resolves through the injected getVariable and compares numerically', async () => {
    const tree = {
      kind: 'clause' as const,
      clause: {
        kind: 'variable' as const,
        key: 'points',
        scope: 'user' as const,
        op: '>=' as const,
        value: 10,
      },
    };
    expect(
      await evaluateConditionTree(tree, { event: makeEvent(), getVariable: async () => 15 }),
    ).toBe(true);
    expect(
      await evaluateConditionTree(tree, { event: makeEvent(), getVariable: async () => 5 }),
    ).toBe(false);
  });
});

describe('isLikelyCatastrophicRegex', () => {
  it('flags the classic nested-quantifier shape', () => {
    expect(isLikelyCatastrophicRegex('(a+)+')).toBe(true);
    expect(isLikelyCatastrophicRegex('(a*)*b')).toBe(true);
  });

  it('does not flag ordinary patterns', () => {
    expect(isLikelyCatastrophicRegex('^hello world$')).toBe(false);
    expect(isLikelyCatastrophicRegex('[a-z]+')).toBe(false);
  });
});

describe('findDangerousRegexPatterns', () => {
  it('walks nested and/or trees and reports every dangerous regex clause', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'regex', pattern: '(a+)+' } },
        {
          kind: 'or',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.message'] } },
            { kind: 'clause', clause: { kind: 'regex', pattern: 'safe.*pattern' } },
          ],
        },
      ],
    };
    expect(findDangerousRegexPatterns(tree)).toEqual(['(a+)+']);
  });

  it('handles malformed/untyped input without throwing', () => {
    expect(findDangerousRegexPatterns(null)).toEqual([]);
    expect(findDangerousRegexPatterns(undefined)).toEqual([]);
    expect(findDangerousRegexPatterns('not a tree')).toEqual([]);
    expect(findDangerousRegexPatterns({})).toEqual([]);
  });
});
