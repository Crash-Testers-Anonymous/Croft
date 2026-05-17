/**
 * Nested AND/OR trigger condition evaluation. Stored as a JSON tree in
 * triggers.condition_tree so a trigger can express e.g.
 * "(platform=twitch AND user_level>=sub) OR bits>=500" — not just a flat
 * AND-list of clauses.
 */
import type { EventType, Platform, StreamEvent, UserLevel } from '@streamtool/shared';

export type ConditionClause =
  | { kind: 'eventType'; values: EventType[] }
  | { kind: 'platform'; values: Platform[] }
  | { kind: 'keyword'; pattern: string; field?: string }
  | { kind: 'regex'; pattern: string; flags?: string; field?: string }
  | { kind: 'userLevel'; min: UserLevel }
  | {
      kind: 'variable';
      key: string;
      scope: 'global' | 'user';
      op: '=' | '!=' | '>' | '>=' | '<' | '<=';
      value: unknown;
    };

export type ConditionNode =
  | { kind: 'and'; children: ConditionNode[] }
  | { kind: 'or'; children: ConditionNode[] }
  | { kind: 'clause'; clause: ConditionClause };

const USER_LEVEL_RANK: Record<UserLevel, number> = {
  everyone: 0,
  follower: 1,
  subscriber: 2,
  vip: 3,
  moderator: 4,
  broadcaster: 5,
};

export interface ConditionEvalContext {
  event: StreamEvent;
  /** Resolves a variable for the `variable` clause kind. */
  getVariable(scope: 'global' | 'user', key: string, userId?: string): Promise<unknown>;
}

export async function evaluateConditionTree(
  node: ConditionNode | undefined,
  ctx: ConditionEvalContext,
): Promise<boolean> {
  if (!node) return true; // no condition tree — trigger fires on any matching event type alone
  switch (node.kind) {
    case 'and': {
      for (const child of node.children) {
        if (!(await evaluateConditionTree(child, ctx))) return false;
      }
      return true;
    }
    case 'or': {
      for (const child of node.children) {
        if (await evaluateConditionTree(child, ctx)) return true;
      }
      return node.children.length === 0;
    }
    case 'clause':
      return evaluateClause(node.clause, ctx);
  }
}

async function evaluateClause(
  clause: ConditionClause,
  ctx: ConditionEvalContext,
): Promise<boolean> {
  const { event } = ctx;
  switch (clause.kind) {
    case 'eventType':
      return clause.values.includes(event.type);
    case 'platform':
      return clause.values.includes(event.platform);
    case 'keyword': {
      const text = extractField(event, clause.field);
      return typeof text === 'string' && text.toLowerCase().includes(clause.pattern.toLowerCase());
    }
    case 'regex': {
      const text = extractField(event, clause.field);
      if (typeof text !== 'string') return false;
      try {
        return new RegExp(clause.pattern, clause.flags).test(text);
      } catch {
        return false; // malformed regex saved by a user — fail closed, don't crash the engine
      }
    }
    case 'userLevel': {
      const level = (event.data?.userLevel as UserLevel) ?? 'everyone';
      return USER_LEVEL_RANK[level] >= USER_LEVEL_RANK[clause.min];
    }
    case 'variable': {
      const userId = clause.scope === 'user' ? event.source.userId : undefined;
      const actual = await ctx.getVariable(clause.scope, clause.key, userId);
      return compareVariable(actual, clause.op, clause.value);
    }
  }
}

function extractField(event: StreamEvent, field?: string): unknown {
  if (!field || field === 'message') return event.data?.message ?? event.data?.content;
  return (event.data as Record<string, unknown> | undefined)?.[field];
}

type VariableOp = '=' | '!=' | '>' | '>=' | '<' | '<=';

function compareVariable(actual: unknown, op: VariableOp, expected: unknown): boolean {
  switch (op) {
    case '=':
      return actual === expected;
    case '!=':
      return actual !== expected;
    case '>':
      return Number(actual) > Number(expected);
    case '>=':
      return Number(actual) >= Number(expected);
    case '<':
      return Number(actual) < Number(expected);
    case '<=':
      return Number(actual) <= Number(expected);
    default:
      return false;
  }
}
