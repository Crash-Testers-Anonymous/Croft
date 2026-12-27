import type { EventSubWsListener } from '@twurple/eventsub-ws';

/** Twitch's own id of the notification that is being handled right now, which stays the same when
 * Twitch sends it again. Twurple does not pass it on; EventSubClient.keepMessageId() does the same
 * for our own channel and explains the hook. */
export function trackMessageId(target: EventSubWsListener): () => string | undefined {
  const listener = target as unknown as {
    _handleSingleEventPayload?: (subscription: unknown, payload: unknown, id: string) => void;
  };
  const dispatch = listener._handleSingleEventPayload?.bind(listener);
  let current: string | undefined;
  if (dispatch) {
    listener._handleSingleEventPayload = (subscription, payload, id) => {
      current = id;
      try {
        dispatch(subscription, payload, id);
      } finally {
        current = undefined;
      }
    };
  }
  return () => current;
}
