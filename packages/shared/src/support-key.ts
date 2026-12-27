import type { StreamEvent } from './types.js';

/** The platform's own id for the event where it has one: the same superchat read again after a
 * restart, or a webhook sent twice, gets the same key. Otherwise the id it was published with. */
export function supportKey(event: Pick<StreamEvent, 'id' | 'platform' | 'data'>): string {
  const { messageId, eventId, txnId, donationId } = event.data ?? {};
  const id = messageId ?? eventId ?? txnId ?? donationId;
  return (typeof id === 'string' && id) || typeof id === 'number'
    ? `${event.platform}:${id}`.slice(0, 255)
    : event.id;
}
