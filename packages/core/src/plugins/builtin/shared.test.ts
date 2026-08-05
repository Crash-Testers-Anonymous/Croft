import { describe, expect, it } from 'vitest';
import type { ConditionNode } from '../../conditions.js';
import {
  buildCommandConditionTree,
  CHAT_LINK_PATTERN,
  chatMessageText,
  commandArgs,
  withUpdatedPermission,
} from './shared.js';

function children(tree: ConditionNode | null): ConditionNode[] {
  if (tree?.kind !== 'and') throw new Error('expected an "and" tree');
  return tree.children;
}

describe('commandArgs', () => {
  it('returns the parsed args array when present', () => {
    expect(commandArgs({ data: { args: ['a', 'b'] } })).toEqual(['a', 'b']);
  });

  it('returns an empty array when data has no args', () => {
    expect(commandArgs({ data: {} })).toEqual([]);
  });

  it('returns an empty array when args is not an array', () => {
    expect(commandArgs({ data: { args: 'not-an-array' } })).toEqual([]);
  });

  it('returns an empty array when data is undefined', () => {
    expect(commandArgs({ data: undefined })).toEqual([]);
  });
});

describe('chatMessageText', () => {
  it('reads from "text" (Twitch shape)', () => {
    expect(chatMessageText({ data: { text: 'hello' } })).toBe('hello');
  });

  it('reads from "message" (YouTube/TikTok shape)', () => {
    expect(chatMessageText({ data: { message: 'hi there' } })).toBe('hi there');
  });

  it('prefers "message" when both are present', () => {
    expect(chatMessageText({ data: { message: 'm', text: 't' } })).toBe('m');
  });

  it('returns an empty string when neither is present', () => {
    expect(chatMessageText({ data: {} })).toBe('');
  });
});

describe('CHAT_LINK_PATTERN', () => {
  it('matches a bare http/https URL', () => {
    expect(CHAT_LINK_PATTERN.test('check this out http://example.com')).toBe(true);
    expect(CHAT_LINK_PATTERN.test('https://example.com/path?q=1')).toBe(true);
  });

  it('does not match plain text with no URL', () => {
    expect(CHAT_LINK_PATTERN.test('no links here at all')).toBe(false);
  });
});

describe('buildCommandConditionTree', () => {
  it('builds an eventType + keyword tree with no userLevel clause for "everyone"', () => {
    expect(buildCommandConditionTree('hello', 'everyone')).toEqual({
      kind: 'and',
      children: [
        { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
        { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: 'hello' } },
      ],
    });
  });

  it('adds a userLevel clause for a restricted minLevel', () => {
    const tree = buildCommandConditionTree('mod-only', 'moderator');
    expect(children(tree)).toContainEqual({
      kind: 'clause',
      clause: { kind: 'userLevel', min: 'moderator' },
    });
  });
});

describe('withUpdatedPermission', () => {
  it('adds a userLevel clause to a tree with none yet', () => {
    const tree = buildCommandConditionTree('hello', 'everyone');
    const updated = withUpdatedPermission(tree, 'subscriber');
    expect(children(updated)).toContainEqual({
      kind: 'clause',
      clause: { kind: 'userLevel', min: 'subscriber' },
    });
  });

  it('replaces an existing userLevel clause rather than duplicating it', () => {
    const tree = buildCommandConditionTree('hello', 'subscriber');
    const updated = withUpdatedPermission(tree, 'moderator');
    const userLevelClauses = children(updated).filter(
      (c) => c.kind === 'clause' && c.clause.kind === 'userLevel',
    );
    expect(userLevelClauses).toEqual([
      { kind: 'clause', clause: { kind: 'userLevel', min: 'moderator' } },
    ]);
  });

  it('removes the userLevel clause entirely when set back to "everyone"', () => {
    const tree = buildCommandConditionTree('hello', 'moderator');
    const updated = withUpdatedPermission(tree, 'everyone');
    expect(
      children(updated).some((c) => c.kind === 'clause' && c.clause.kind === 'userLevel'),
    ).toBe(false);
  });

  it('preserves other clauses untouched', () => {
    const tree = buildCommandConditionTree('hello', 'everyone');
    const updated = withUpdatedPermission(tree, 'vip');
    expect(children(updated)).toContainEqual({
      kind: 'clause',
      clause: { kind: 'keyword', field: 'command', pattern: 'hello' },
    });
  });

  it('returns null for a tree shape it does not recognize', () => {
    expect(withUpdatedPermission({ kind: 'or', children: [] }, 'moderator')).toBeNull();
    expect(withUpdatedPermission(null, 'moderator')).toBeNull();
    expect(withUpdatedPermission('not-a-tree', 'moderator')).toBeNull();
  });
});
