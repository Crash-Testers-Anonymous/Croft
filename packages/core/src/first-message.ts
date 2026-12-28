/**
 * A viewer's first message this stream session. The flag is stamped when the chat event is
 * published (@streamtool/shared first-time-chatters.ts); core re-publishes it as its own event so
 * actions and other services can trigger on it.
 */
import { publishEvent, type StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { ConditionNode } from './conditions.js';

export function isFirstMessage(event: StreamEvent): boolean {
  return (
    (event.type === 'chat.message' || event.type === 'chat.command') &&
    event.data.isFirstTimeChatter === true
  );
}

export async function publishFirstMessage(publisher: Redis, event: StreamEvent): Promise<void> {
  if (!isFirstMessage(event)) return;
  await publishEvent(publisher, {
    // Derived, so a second try is the same event and readers skip it.
    id: `${event.id}:first`,
    platform: event.platform,
    type: 'chat.first_message',
    source: event.source,
    data: { ...event.data },
  });
}

/**
 * chat.first_message repeats a chat message, so only a trigger that names it may match. Otherwise
 * an existing keyword or catch-all trigger would run twice for one message.
 */
export function triggerAcceptsEvent(
  tree: ConditionNode | undefined,
  type: StreamEvent['type'],
): boolean {
  if (type !== 'chat.first_message') return true;
  if (!tree) return false;
  if (tree.kind === 'clause') {
    return tree.clause.kind === 'eventType' && tree.clause.values.includes(type);
  }
  return tree.children.some((child) => triggerAcceptsEvent(child, type));
}
