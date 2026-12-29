/**
 * Common helpers shared across builtin/*.ts's domain-grouped action-step registrations — pulled
 * out of what used to be one 1,200+-line builtin.ts (see this directory's own index.ts for the
 * split rationale). Nothing here is plugin-facing API; these are internal to core's own
 * first-party step implementations.
 */
import type { Database } from '@streamtool/db';
import type { Platform, StreamEvent, UserLevel } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { ConditionNode } from '../../conditions.js';
import { publishCommand } from '../../redis.js';
import { CONNECTOR_BY_PLATFORM } from '../platform-targets.js';

export interface BuiltinStepDeps {
  db: Database;
  publisher: Redis;
  wsBroadcast: (message: unknown) => void;
}

export function manifest(name: string) {
  return { name, type: 'action-step' as const, version: '0.1.0', entry: 'builtin' };
}

// One action step can't pin an event handler slot indefinitely — bounds delay's `ms` and
// http.request's round-trip so a bad/malicious action can't stall the (bounded-concurrency, but
// still finite) event-handling pool forever.
export const MAX_DELAY_MS = 5 * 60_000;
export const HTTP_REQUEST_TIMEOUT_MS = 10_000;

// Twitch's chat message cap is ~500 chars; other connectors are at least as generous. Leaving
// headroom below that (rather than targeting it exactly) keeps chat.help's output comfortably
// under the limit even after whatever prefix/formatting a connector adds on top.
export const CHAT_MESSAGE_MAX_LEN = 450;

export const VALID_USER_LEVELS: UserLevel[] = [
  'everyone',
  'follower',
  'subscriber',
  'vip',
  'moderator',
  'broadcaster',
];

/** The chat.command connectors (twitch/chat.ts, youtube/events.ts, tiktok/normalize.ts) all parse
 * `!command arg1 arg2` into `event.data.args: string[]` — shared here so every chat-facing step
 * below reads it the same way instead of re-deriving the same `as { args?: unknown }` cast. Events
 * with no args (chat.message, or a chat.command with none typed) get an empty array, never
 * undefined, so callers can index into it without an extra null check. */
export function commandArgs(event: { data: unknown }): string[] {
  const args = (event.data as { args?: unknown } | undefined)?.args;
  return Array.isArray(args) ? (args as string[]) : [];
}

/** Chat text lives under a different key per connector — twitch/chat.ts uses `text`,
 * youtube/events.ts and tiktok/normalize.ts use `message` — so chat.link_guard needs to check
 * both rather than picking one. */
export function chatMessageText(event: { data: unknown }): string {
  const data = event.data as { message?: unknown; text?: unknown } | undefined;
  return String(data?.message ?? data?.text ?? '');
}

export const CHAT_LINK_PATTERN = /\bhttps?:\/\/\S+/i;

/** Same condition-tree shape packages/dashboard/lib/actions-core.ts's saveChatCommandTrigger
 * builds for a `!command add`-created command — must stay in sync with that, and with
 * commands.ts's deriveCommandInfo, which is what reads it back. */
export function buildCommandConditionTree(name: string, minLevel: UserLevel): ConditionNode {
  const children: ConditionNode[] = [
    { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
    { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: name } },
  ];
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }
  return { kind: 'and', children };
}

/** Surgical edit for `!command permission` — replaces (or adds/removes) the userLevel clause
 * within an existing tree instead of rebuilding it from scratch, so any other clause a streamer
 * added by hand on the dashboard (a platform restriction, say) survives untouched. Only handles
 * the top-level-'and' shape buildCommandConditionTree itself produces; a tree that doesn't match
 * (hand-built into something more exotic) is left alone and the caller reports that edit refused. */
export function withUpdatedPermission(tree: unknown, minLevel: UserLevel): ConditionNode | null {
  if (
    !tree ||
    typeof tree !== 'object' ||
    (tree as ConditionNode).kind !== 'and' ||
    !Array.isArray((tree as { children?: unknown }).children)
  ) {
    return null;
  }
  const node = tree as { kind: 'and'; children: ConditionNode[] };
  const children = node.children.filter(
    (c) => !(c.kind === 'clause' && c.clause.kind === 'userLevel'),
  );
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }
  return { kind: 'and', children };
}

/** Shared by chat.send and chat.help — both just need to get a rendered message out to one or
 * all connected chat platforms. Resolves 'all' the same way chat.send always has. */
export async function sendChatMessage(
  publisher: Redis,
  targetPlatform: Platform | 'all' | undefined,
  contextEvent: StreamEvent,
  message: string,
): Promise<void> {
  const resolved = targetPlatform ?? contextEvent.platform;
  const platforms =
    resolved === 'all' ? (['twitch', 'youtube', 'tiktok', 'kick'] as const) : ([resolved] as const);
  for (const platform of platforms) {
    const target = CONNECTOR_BY_PLATFORM[platform];
    if (!target) continue;
    const eventData = (contextEvent.data as { liveChatId?: string; broadcastId?: string }) ?? {};
    const payload: Record<string, unknown> = { message };
    if (platform === 'youtube' && eventData.liveChatId) {
      payload.liveChatId = eventData.liveChatId;
    }
    if (platform === 'youtube' && eventData.broadcastId) {
      payload.broadcastId = eventData.broadcastId;
    }
    await publishCommand(publisher, { target, type: 'chat.send', payload });
  }
}
