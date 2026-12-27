/**
 * Derives the streamer-facing chat command list from the existing actions/triggers data — there
 * is no dedicated "command" entity (see the feature's design notes). A chat command is just an
 * `actions` row with an event trigger whose `conditionTree` contains a
 * `{ kind: 'eventType', values: [...'chat.command'...] }` clause combined with a
 * `{ kind: 'keyword' | 'regex', field: 'command', ... }` clause targeting the command name that
 * packages/twitch/src/chat.ts parses into `event.data.command`.
 *
 * This is the single source of truth consumed by:
 *  - core's own `GET /commands` (http.ts) — the Dashboard's Commands page
 *  - the built-in `chat.help` action step (plugins/builtin.ts) — in-chat listing
 * public-api's list for a streamer's own website is the stricter publicCommands() below.
 */
import type { Database } from '@streamtool/db';
import type { Platform, UserLevel } from '@streamtool/shared';
import { type ConditionClause, type ConditionNode, USER_LEVEL_RANK } from './conditions.js';
import { actionsOfGamesThatAreOff } from './games/screen.js';
import * as repo from './repo.js';

export interface CommandInfo {
  actionId: number;
  actionName: string;
  description: string | null;
  enabled: boolean;
  /** Clean literal command name (e.g. "discord" for `!discord`), derived from a single
   * `keyword` clause targeting the `command` field. Null when the command can't be cleanly
   * derived — see `isRegex` / `isComplex`. */
  command: string | null;
  /** True when the (sole) command-matching clause found is a `regex` clause rather than a
   * `keyword` clause — the raw pattern is not a literal command name (may contain wildcards),
   * so `command` is left null and the pattern is surfaced via `rawPatterns` instead. */
  isRegex: boolean;
  /** True when the tree contains more than one distinct command-matching clause (e.g. an OR of
   * several different command names/patterns under one action) — too ambiguous to name a single
   * command, so `command` is left null rather than guessing. */
  isComplex: boolean;
  /** Raw keyword/regex patterns found for this action's command clause(s) — populated whenever
   * `isRegex` or `isComplex` is true (or always, for transparency even in the clean case). */
  rawPatterns: string[];
  cooldownMs: number;
  cooldownScope: string;
  /** The `userLevel` clause's `min`, if the tree has one anywhere — the permission floor to use
   * this command (e.g. "moderator only"). Null if the tree has no userLevel gate. */
  userLevel: UserLevel | null;
  /** The `platform` clause's `values`, if the tree has one anywhere — restricts which platform(s)
   * this command fires on. Null means no platform clause was found (fires on any platform). */
  platforms: Platform[] | null;
}

interface FoundCommandClause {
  kind: 'keyword' | 'regex';
  pattern: string;
}

interface WalkResult {
  hasChatCommandEventType: boolean;
  commandClauses: FoundCommandClause[];
  userLevel: UserLevel | null;
  platforms: Platform[] | null;
}

/** Recursively walks an AND/OR condition tree, collecting everything needed to describe one
 * action's chat-command shape. Tolerant of malformed/untyped trees (they arrive as raw JSONB) —
 * anything unexpected is just ignored rather than thrown. */
function walkTree(node: unknown, result: WalkResult): void {
  if (!node || typeof node !== 'object') return;
  const n = node as { kind?: string; children?: unknown[]; clause?: ConditionClause };

  if (n.kind === 'and' || n.kind === 'or') {
    for (const child of n.children ?? []) walkTree(child, result);
    return;
  }

  if (n.kind === 'clause' && n.clause) {
    const clause = n.clause;
    if (clause.kind === 'eventType' && Array.isArray(clause.values)) {
      if ((clause.values as string[]).includes('chat.command')) {
        result.hasChatCommandEventType = true;
      }
    } else if (clause.kind === 'keyword' && clause.field === 'command') {
      result.commandClauses.push({ kind: 'keyword', pattern: clause.pattern });
    } else if (clause.kind === 'regex' && clause.field === 'command') {
      result.commandClauses.push({ kind: 'regex', pattern: clause.pattern });
    } else if (clause.kind === 'userLevel' && result.userLevel === null) {
      result.userLevel = clause.min;
    } else if (clause.kind === 'platform' && result.platforms === null) {
      result.platforms = clause.values;
    }
  }
}

/** Dedupes found command clauses by kind+pattern — the same clause can be reachable via multiple
 * branches of a tree (rare, but not worth double-counting as "ambiguous"). */
function dedupeClauses(clauses: FoundCommandClause[]): FoundCommandClause[] {
  const seen = new Set<string>();
  const out: FoundCommandClause[] = [];
  for (const c of clauses) {
    const key = `${c.kind}:${c.pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** Derives one CommandInfo from a loaded action + its event trigger's conditionTree, or null if
 * this action doesn't represent a chat command at all (no `chat.command` eventType clause found
 * anywhere in the tree). */
export function deriveCommandInfo(
  action: {
    id: number;
    name: string;
    enabled: boolean;
    description: string | null;
  },
  trigger: {
    conditionTree: unknown;
    cooldownMs: number;
    cooldownScope: string;
  },
): CommandInfo | null {
  const result: WalkResult = {
    hasChatCommandEventType: false,
    commandClauses: [],
    userLevel: null,
    platforms: null,
  };
  walkTree(trigger.conditionTree as ConditionNode | undefined, result);

  if (!result.hasChatCommandEventType) return null;

  const clauses = dedupeClauses(result.commandClauses);

  let command: string | null = null;
  let isRegex = false;
  let isComplex = false;

  if (clauses.length === 1) {
    const [only] = clauses;
    if (only.kind === 'keyword') {
      command = only.pattern;
    } else {
      isRegex = true; // a regex pattern isn't a literal command name — don't fabricate one
    }
  } else if (clauses.length > 1) {
    // Multiple distinct command clauses (e.g. an OR of different command names/patterns) —
    // genuinely ambiguous which single command name this represents. List the action, but don't
    // guess.
    isComplex = true;
  }
  // clauses.length === 0: a chat.command trigger with no command-matching clause at all (fires
  // on every command). Still a real action worth surfacing, just with no derivable name.

  return {
    actionId: action.id,
    actionName: action.name,
    description: action.description,
    enabled: action.enabled,
    command,
    isRegex,
    isComplex,
    rawPatterns: clauses.map((c) => c.pattern),
    cooldownMs: trigger.cooldownMs,
    cooldownScope: trigger.cooldownScope,
    userLevel: result.userLevel,
    platforms: result.platforms,
  };
}

/** All chat commands derivable from every event-triggered action (enabled or disabled) — the
 * single source of truth for the Dashboard's Commands page and the built-in chat.help step. */
export async function listCommands(db: Database): Promise<CommandInfo[]> {
  const rows = await repo.loadAllEventActionsWithTriggers(db);
  const commands: CommandInfo[] = [];
  for (const row of rows) {
    const info = deriveCommandInfo(
      { id: row.id, name: row.name, enabled: row.enabled, description: row.description },
      row.trigger,
    );
    if (info) commands.push(info);
  }
  return commands;
}

/** What a stranger may know about a command (public-api). */
export interface PublicCommand {
  command: string;
  actionName: string;
  description: string | null;
  cooldownMs: number;
  cooldownScope: string;
  userLevel: UserLevel | null;
  platforms: Platform[] | null;
}

/** The clauses that must all hold, or null when the tree is anything but plain ANDs. */
function requiredClauses(node: unknown): ConditionClause[] | null {
  const n = node as { kind?: string; children?: unknown[]; clause?: ConditionClause } | null;
  if (n?.kind === 'clause' && n.clause) return [n.clause];
  if (n?.kind !== 'and' || !Array.isArray(n.children)) return null;
  const parts = n.children.map(requiredClauses);
  return parts.includes(null) ? null : (parts as ConditionClause[][]).flat();
}

/** A command every viewer below moderator can use, or null. Only a tree this fully understands
 * passes: one command name, and nothing else than platform and level clauses, all required. An OR,
 * a variable, a regex or a condition on another field can hide who the command is for, so those are
 * left out rather than guessed. */
export function derivePublicCommand(
  action: { name: string; enabled: boolean; description: string | null },
  trigger: { conditionTree: unknown; cooldownMs: number; cooldownScope: string },
): PublicCommand | null {
  const clauses = action.enabled ? requiredClauses(trigger.conditionTree) : null;
  if (!clauses) return null;

  const commands: string[] = [];
  let isChatCommand = false;
  let userLevel: UserLevel | null = null;
  let platforms: Platform[] | null = null;
  for (const clause of clauses) {
    if (clause.kind === 'eventType' && clause.values?.includes('chat.command')) {
      isChatCommand = true;
    } else if (clause.kind === 'keyword' && clause.field === 'command') {
      commands.push(clause.pattern);
    } else if (clause.kind === 'platform' && !platforms) {
      platforms = clause.values;
    } else if (
      clause.kind === 'userLevel' &&
      USER_LEVEL_RANK[clause.min] < USER_LEVEL_RANK.moderator
    ) {
      if (!userLevel || USER_LEVEL_RANK[clause.min] > USER_LEVEL_RANK[userLevel]) {
        userLevel = clause.min;
      }
    } else {
      return null;
    }
  }
  if (!isChatCommand || commands.length !== 1 || !commands[0]) return null;
  return {
    command: commands[0],
    actionName: action.name,
    description: action.description,
    cooldownMs: trigger.cooldownMs,
    cooldownScope: trigger.cooldownScope,
    userLevel,
    platforms,
  };
}

/** The commands viewers can use right now, for public-api. Like `!commands`, without the commands
 * of games that are switched off. */
export async function publicCommands(db: Database): Promise<PublicCommand[]> {
  const off = await actionsOfGamesThatAreOff(db);
  return (await repo.loadAllEventActionsWithTriggers(db))
    .filter((row) => !off.has(row.id))
    .flatMap((row) => derivePublicCommand(row, row.trigger) ?? []);
}
