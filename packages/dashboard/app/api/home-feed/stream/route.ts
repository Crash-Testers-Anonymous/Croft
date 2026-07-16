import type { EventType } from '@streamtool/shared';
import {
  currentCoreWsStatus,
  ensureCoreWsBridgeStarted,
  onCoreEvent,
  onCoreWsStatus,
} from '@/lib/core-ws-bridge';
import { getHomeFeedData, type HomeFeedData } from '@/lib/home-feed-data';

// Mirrors core/src/event-log.ts's LOGGED_EVENT_TYPES — duplicated rather than imported since
// that's a core-internal module, not something exposed via a shared package. Used purely as a
// "is it worth re-fetching for this WS event" filter below (see onCoreEvent's own comment) — kept
// as its own const (not re-derived from getHomeFeedData's allEventTypes, which is DB-driven and
// empty on a fresh install) so the check works correctly from the very first event, before any
// row has ever been written to the events table.
const LOGGED_EVENT_TYPES_FOR_REFETCH = new Set<EventType>([
  'follow',
  'subscribe',
  'subscribe.gift',
  'subscribe.milestone',
  'cheer',
  'superchat',
  'gift',
  'donation',
  'raid',
  'host',
  'redeem',
  'like',
  'share',
  'ban',
  'timeout',
  'message.delete',
  'moderation.flag',
  'prediction.begin',
  'prediction.progress',
  'prediction.lock',
  'prediction.end',
  'poll.begin',
  'poll.progress',
  'poll.end',
  'hypetrain.begin',
  'hypetrain.progress',
  'hypetrain.end',
  'hypetrain.cooldown',
  'kofi.donation',
]);

type SsePayload = HomeFeedData | { status: 'connected' | 'disconnected' } | { error: string };

// Server-Sent Events, not a second WebSocket server — replaces the Overview page's old 5s
// `/api/home-feed` polling loop with a live push, bridged off core's EXISTING WebSocket server
// (see lib/core-ws-bridge.ts's own doc comment for the full architecture rationale: one shared
// server-side WS connection to core, fanned out to every browser tab via SSE, keeping
// CORE_WS_TOKEN server-side only). SSE over a fresh browser-facing WS because: no new dependency
// needed in the browser bundle, Next.js Route Handlers support a streaming Response natively (no
// custom server required, unlike a browser-facing WS endpoint would need), and this is a one-way
// server-to-client feed — the client never needs to send anything back over this connection
// (filter/clear actions already go through the existing Server Actions in home-feed-actions.ts).
//
// Session-gated the same as every other route — see proxy.ts, which only exempts /api/health and
// the auth routes.
export async function GET(): Promise<Response> {
  ensureCoreWsBridgeStarted();

  const encoder = new TextEncoder();
  let closed = false;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeEvent: (() => void) | undefined;
  let unsubscribeStatus: (() => void) | undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      function send(payload: SsePayload): void {
        if (closed) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      }

      // Initial snapshot immediately on connect — same data shape /api/home-feed always returned,
      // so a fresh SSE connection doesn't have to wait for the NEXT event to show anything, and
      // the initial "connected"/"disconnected" status reflects the bridge's ACTUAL current state
      // rather than assuming connected.
      try {
        send(await getHomeFeedData());
      } catch (err) {
        send({ error: err instanceof Error ? err.message : 'Failed to load home feed data' });
      }
      send({ status: currentCoreWsStatus() });

      // Debounced re-fetch: a raid or gift-sub burst can fire many events within milliseconds —
      // re-querying the DB (and re-running getHomeFeedData's core.get() calls) once per event
      // would mean a burst of N events does N redundant round trips for what's ultimately one
      // "here's the latest state" push. Collapsing bursts into one fetch per ~250ms window keeps
      // this proportional to how often the visible data can actually usefully change, not to raw
      // event volume — same debounce-by-coalescing pattern packages/tts/src/index.ts's own
      // QUEUE_UPDATE_THROTTLE_MS already uses for an analogous "don't push once per event"
      // problem.
      const REFETCH_DEBOUNCE_MS = 250;
      function scheduleRefetch(): void {
        if (refetchTimer) return;
        refetchTimer = setTimeout(async () => {
          refetchTimer = undefined;
          try {
            send(await getHomeFeedData());
          } catch (err) {
            send({
              error: err instanceof Error ? err.message : 'Failed to refresh home feed data',
            });
          }
        }, REFETCH_DEBOUNCE_MS);
      }

      unsubscribeEvent = onCoreEvent((event) => {
        // Only re-fetch for event TYPES the home feed's own `events` table query could ever
        // surface — every OTHER event type (chat.message, viewer.join/leave, watchtime.tick, ...)
        // is real traffic on this same WS bridge but can never appear in getHomeFeedData's
        // results, so re-fetching for it would be pure waste. This is a conservative allow-list
        // check against the event's own `type` field, not a re-implementation of
        // getHomeFeedData's actual SQL filter (visibleTypes/clearedAt) — those still apply
        // correctly inside getHomeFeedData itself; this is purely "is it worth re-fetching at
        // all."
        const type = (event as { type?: unknown } | null)?.type;
        if (typeof type === 'string' && LOGGED_EVENT_TYPES_FOR_REFETCH.has(type as EventType)) {
          scheduleRefetch();
        }
      });
      unsubscribeStatus = onCoreWsStatus((status) => send({ status }));

      controller.enqueue(encoder.encode(': connected\n\n')); // SSE comment line, keeps some proxies from buffering
    },
    cancel() {
      // Fires when the browser closes the EventSource (tab closed/navigated away) or the
      // underlying connection drops — the Web Streams API's equivalent of a Node stream's
      // 'close' event. Without this, every closed tab would leave its onCoreEvent/onCoreWsStatus
      // listeners registered on the shared bus forever — a slow, unbounded memory leak across
      // however many tabs get opened and closed over the dashboard process's lifetime.
      closed = true;
      if (refetchTimer) clearTimeout(refetchTimer);
      unsubscribeEvent?.();
      unsubscribeStatus?.();
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Nginx-specific, harmless elsewhere — disables response buffering for this route so SSE
      // frames reach the client promptly instead of sitting in a proxy buffer.
      'x-accel-buffering': 'no',
    },
  });
}
