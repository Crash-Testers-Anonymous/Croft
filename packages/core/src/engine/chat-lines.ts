/** Chat lines since the last tick, kept in memory so chat costs no database write per message. */
import type { StreamEvent } from '@streamtool/shared';

let pending = 0;

export function countChatLine(event: Pick<StreamEvent, 'type' | 'platform'>): void {
  if (event.platform === 'internal') return;
  if (event.type === 'chat.message' || event.type === 'chat.command') pending++;
}

export function takeChatLines(): number {
  const lines = pending;
  pending = 0;
  return lines;
}
