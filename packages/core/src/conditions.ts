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

const MAX_REGEX_INPUT_LENGTH = 300;

/** Exported for reuse outside condition-tree evaluation — e.g. automod.ts's exemption-tier check
 * needs the exact same "is this UserLevel at least as privileged as X" comparison this file
 * already implements for the `userLevel` clause, and duplicating the rank table would risk the
 * two definitions drifting apart. */
export const USER_LEVEL_RANK: Record<UserLevel, number> = {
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
      return false; // an OR with no children (or none matching) has nothing to be true about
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
      if (typeof text !== 'string') return false;
      const [value, pattern] = [text.toLowerCase(), clause.pattern.toLowerCase()];
      // A command name is matched whole, or !hugs would also run !hug.
      return clause.field === 'command' ? value === pattern : value.includes(pattern);
    }
    case 'regex': {
      const text = extractField(event, clause.field);
      if (typeof text !== 'string') return false;
      // Bounds worst-case backtracking cost by capping input length regardless of the pattern —
      // a ReDoS pattern's blowup scales with input length, so a short cap keeps even a
      // pathological pattern's worst case small. Complements (not replaces) the write-time
      // heuristic below; see isLikelyCatastrophicRegex.
      const bounded = text.slice(0, MAX_REGEX_INPUT_LENGTH);
      try {
        // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- user-defined condition regex; input is capped at MAX_REGEX_INPUT_LENGTH and a bad pattern fails closed
        return new RegExp(clause.pattern, clause.flags).test(bounded);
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
  if (!field || field === 'message') {
    return event.data?.text ?? event.data?.message ?? event.data?.content;
  }
  return (event.data as Record<string, unknown> | undefined)?.[field];
}

type VariableOp = '=' | '!=' | '>' | '>=' | '<' | '<=';

// --- Write-time ReDoS heuristic (used by http.ts's PUT /actions/:id/trigger) ---

// Catches the classic catastrophic-backtracking shape — a quantified group nested inside another
// quantifier, e.g. `(a+)+`, `(a*)*` — the single most common cause of pathological regex blowup.
// This is a heuristic, not a full grammar analysis; it's a second line of defense on top of the
// input-length cap above, which bounds worst-case cost regardless of what slips past this check.
const NESTED_QUANTIFIER_RE = /\([^()]*[+*][^()]*\)[+*]/;

export function isLikelyCatastrophicRegex(pattern: string): boolean {
  return NESTED_QUANTIFIER_RE.test(pattern);
}

/** Walks an (untyped, since it arrives as raw JSON off the wire) condition tree and returns every regex pattern that looks catastrophic. */
export function findDangerousRegexPatterns(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  const n = node as {
    kind?: string;
    children?: unknown[];
    clause?: { kind?: string; pattern?: string };
  };
  if (n.kind === 'and' || n.kind === 'or') {
    return (n.children ?? []).flatMap((child) => findDangerousRegexPatterns(child));
  }
  if (n.kind === 'clause' && n.clause?.kind === 'regex' && typeof n.clause.pattern === 'string') {
    return isLikelyCatastrophicRegex(n.clause.pattern) ? [n.clause.pattern] : [];
  }
  return [];
}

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
