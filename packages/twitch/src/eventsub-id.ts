import { createLogger } from '@streamtool/shared';
import type { EventSubWsListener } from '@twurple/eventsub-ws';

const log = createLogger('twitch');

/** Reads Twitch's own id of the notification that is being handled right now, which stays the same
 * when Twitch sends it again. Twurple does not give it to the handlers, but its (private) dispatch
 * calls them synchronously, so the id is noted around that call. */
export function trackMessageId(target: EventSubWsListener): () => string | undefined {
  const listener = target as unknown as {
    _handleSingleEventPayload?: (subscription: unknown, payload: unknown, id: string) => void;
  };
  const dispatch = listener._handleSingleEventPayload?.bind(listener);
  let current: string | undefined;
  if (!dispatch) {
    log.warn('EventSub message ids unavailable: the Twurple internals changed');
    return () => undefined;
  }
  listener._handleSingleEventPayload = (subscription, payload, id) => {
    current = id;
    try {
      dispatch(subscription, payload, id);
    } finally {
      current = undefined;
    }
  };
  return () => current;
}
