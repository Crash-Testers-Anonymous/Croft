import { describe, expect, it } from 'vitest';
import { deriveCommandInfo, derivePublicCommand } from './commands.js';

function action(
  overrides: Partial<{
    id: number;
    name: string;
    enabled: boolean;
    description: string | null;
  }> = {},
) {
  return { id: 1, name: 'Discord shoutout', enabled: true, description: null, ...overrides };
}

function trigger(
  conditionTree: unknown,
  overrides: Partial<{ cooldownMs: number; cooldownScope: string }> = {},
) {
  return { conditionTree, cooldownMs: 0, cooldownScope: 'global', ...overrides };
}

describe('deriveCommandInfo', () => {
  it('extracts a clean literal command from a top-level AND of eventType + keyword(field=command)', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'discord', field: 'command' } },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info).not.toBeNull();
    expect(info?.command).toBe('discord');
    expect(info?.isRegex).toBe(false);
    expect(info?.isComplex).toBe(false);
    expect(info?.rawPatterns).toEqual(['discord']);
  });

  it('marks a regex-based command clause as regex-derived instead of fabricating a literal name', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        {
          kind: 'clause',
          clause: { kind: 'regex', pattern: '^so(cials?)?$', field: 'command' },
        },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info).not.toBeNull();
    expect(info?.command).toBeNull();
    expect(info?.isRegex).toBe(true);
    expect(info?.isComplex).toBe(false);
    expect(info?.rawPatterns).toEqual(['^so(cials?)?$']);
  });

  it('returns null (excluded) for an action whose tree has no chat.command eventType clause at all', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['follow'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'discord', field: 'command' } },
      ],
    };
    expect(deriveCommandInfo(action(), trigger(tree))).toBeNull();
  });

  it('still returns a disabled action, marked disabled rather than excluding it', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'uptime', field: 'command' } },
      ],
    };
    const info = deriveCommandInfo(action({ enabled: false }), trigger(tree));
    expect(info).not.toBeNull();
    expect(info?.enabled).toBe(false);
    expect(info?.command).toBe('uptime');
  });

  it('marks an OR of multiple distinct command clauses as complex rather than guessing one', () => {
    const tree = {
      kind: 'or',
      children: [
        {
          kind: 'and',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
            { kind: 'clause', clause: { kind: 'keyword', pattern: 'discord', field: 'command' } },
          ],
        },
        {
          kind: 'and',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
            { kind: 'clause', clause: { kind: 'keyword', pattern: 'twitter', field: 'command' } },
          ],
        },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info).not.toBeNull();
    expect(info?.command).toBeNull();
    expect(info?.isComplex).toBe(true);
    expect(info?.rawPatterns.sort()).toEqual(['discord', 'twitter']);
  });

  it('extracts a single clause nested under an OR branch that unambiguously represents one command', () => {
    const tree = {
      kind: 'or',
      children: [
        {
          kind: 'clause',
          clause: { kind: 'keyword', pattern: 'socials', field: 'command' },
        },
      ],
    };
    // eventType clause lives alongside in a sibling AND wrapping the whole trigger in practice,
    // but the walker only needs to find it *somewhere* in the tree — model that here directly.
    const wrapped = {
      kind: 'and',
      children: [{ kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } }, tree],
    };
    const info = deriveCommandInfo(action(), trigger(wrapped));
    expect(info?.command).toBe('socials');
    expect(info?.isComplex).toBe(false);
  });

  it('surfaces the userLevel clause min anywhere in the tree as the permission floor', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'timeout', field: 'command' } },
        { kind: 'clause', clause: { kind: 'userLevel', min: 'moderator' } },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info?.userLevel).toBe('moderator');
  });

  it('returns no userLevel when the tree has no userLevel clause', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'uptime', field: 'command' } },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info?.userLevel).toBeNull();
  });

  it('lists a chat.command trigger with no command-matching clause (fires on every command), with a null command name', () => {
    const tree = {
      kind: 'clause',
      clause: { kind: 'eventType', values: ['chat.command'] },
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info).not.toBeNull();
    expect(info?.command).toBeNull();
    expect(info?.isRegex).toBe(false);
    expect(info?.isComplex).toBe(false);
    expect(info?.rawPatterns).toEqual([]);
  });

  it('ignores a keyword clause targeting a non-command field (e.g. plain chat text matching)', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'hello' } }, // no field -> defaults to message, not command
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info?.command).toBeNull();
    expect(info?.rawPatterns).toEqual([]);
  });

  it('deduplicates the same command clause reachable via multiple branches instead of flagging it complex', () => {
    const tree = {
      kind: 'or',
      children: [
        {
          kind: 'and',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
            { kind: 'clause', clause: { kind: 'keyword', pattern: 'so', field: 'command' } },
          ],
        },
        {
          kind: 'and',
          children: [
            { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
            { kind: 'clause', clause: { kind: 'keyword', pattern: 'so', field: 'command' } },
          ],
        },
      ],
    };
    const info = deriveCommandInfo(action(), trigger(tree));
    expect(info?.command).toBe('so');
    expect(info?.isComplex).toBe(false);
  });

  it('carries through description, cooldown, and cooldownScope unchanged', () => {
    const tree = {
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', pattern: 'lurk', field: 'command' } },
      ],
    };
    const info = deriveCommandInfo(
      action({ description: 'Marks you as lurking.' }),
      trigger(tree, { cooldownMs: 5000, cooldownScope: 'per-user' }),
    );
    expect(info?.description).toBe('Marks you as lurking.');
    expect(info?.cooldownMs).toBe(5000);
    expect(info?.cooldownScope).toBe('per-user');
  });
});

describe('derivePublicCommand', () => {
  const clause = (c: object) => ({ kind: 'clause', clause: c });
  const chat = clause({ kind: 'eventType', values: ['chat.command'] });
  const word = (pattern: string) => clause({ kind: 'keyword', field: 'command', pattern });
  const level = (min: string) => clause({ kind: 'userLevel', min });
  const and = (...children: unknown[]) => ({ kind: 'and', children });
  const or = (...children: unknown[]) => ({ kind: 'or', children });
  const derive = (tree: unknown, enabled = true) =>
    derivePublicCommand(action({ enabled }), trigger(tree, { cooldownMs: 5000 }));

  it('shows a plain command, with nothing internal', () => {
    expect(derive(and(chat, word('discord')))).toEqual({
      command: 'discord',
      actionName: 'Discord shoutout',
      description: null,
      cooldownMs: 5000,
      cooldownScope: 'global',
      userLevel: null,
      platforms: null,
    });
  });

  it.each(['everyone', 'follower', 'subscriber', 'vip'])('shows a command for %s', (min) => {
    expect(derive(and(chat, word('x'), level(min)))?.userLevel).toBe(min);
  });

  it('understands nested ANDs, and names the highest level of several', () => {
    const tree = and(
      and(chat, word('x')),
      level('follower'),
      and(level('vip'), clause({ kind: 'platform', values: ['twitch'] })),
    );
    expect(derive(tree)).toMatchObject({ userLevel: 'vip', platforms: ['twitch'] });
  });

  it.each([
    ['a moderator command', and(chat, word('x'), level('moderator'))],
    ['a broadcaster command', and(chat, word('x'), level('broadcaster'))],
    ['a level this version does not know', and(chat, word('x'), level('editor'))],
    [
      'a moderator level behind a lower one',
      and(chat, word('x'), level('vip'), level('moderator')),
    ],
    ['a moderator level in a nested AND', and(chat, and(word('x'), and(level('moderator'))))],
    ['a level inside an OR', and(chat, word('x'), or(level('moderator'), level('vip')))],
    ['an OR around it', or(and(chat, word('x')), and(chat, word('x'), level('moderator')))],
    [
      'a variable',
      and(
        chat,
        word('x'),
        clause({ kind: 'variable', key: 'k', scope: 'user', op: '=', value: 1 }),
      ),
    ],
    [
      'a condition on another field',
      and(chat, word('x'), clause({ kind: 'keyword', field: 'userLevel', pattern: 'moderator' })),
    ],
    ['a regex', and(chat, clause({ kind: 'regex', field: 'command', pattern: '^x$' }))],
    ['two names', and(chat, word('x'), word('y'))],
    ['no name', and(chat)],
    ['no chat command', and(word('x'))],
    ['an unknown node', and(chat, word('x'), { kind: 'not', children: [level('vip')] })],
    ['no tree', null],
  ])('leaves out %s', (_name, tree) => {
    expect(derive(tree)).toBeNull();
  });

  it('leaves out a disabled command', () => {
    expect(derive(and(chat, word('discord')), false)).toBeNull();
  });
});
