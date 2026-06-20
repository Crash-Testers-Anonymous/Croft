import { describe, expect, it } from 'vitest';
import { deriveCommandInfo } from './commands.js';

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
