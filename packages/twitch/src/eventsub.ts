/**
 * Twitch EventSub over WebSocket, via @twurple/eventsub-ws's EventSubWsListener
 * per PR review — replaces the hand-rolled session_welcome/keepalive/reconnect
 * state machine with a maintained client that already implements Twitch's
 * reconnect semantics correctly. Registers every Phase 3 subscription type
 * and normalizes each typed event to a StreamEvent.
 */
import { createLogger, type StreamEvent } from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import type { Redis } from 'ioredis';
import * as normalize from './normalize.js';
import { publishEvent } from './redis.js';

const log = createLogger('twitch');

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

export class EventSubClient {
  private readonly listener: EventSubWsListener;
  private messageId: string | undefined;
  private readonly api: ApiClient;

  constructor(
    api: ApiClient,
    private readonly publisher: Redis,
    broadcasterId: string,
    moderatorId: string,
    private readonly hasScope: (scope: string) => boolean = () => true,
  ) {
    this.api = api;
    this.listener = new EventSubWsListener({ apiClient: api });
    this.listener.onSubscriptionCreateFailure((subscription, error) =>
      log.error('EventSub subscription failed', { subscription: subscription.id, error }),
    );
    this.keepMessageId();
    this.registerSubscriptions(broadcasterId, moderatorId);
  }

  /** Twurple's handlers are not given EventSub's message id, which is what stays the same when
   * Twitch sends a notification again. Its (private) dispatch calls the handler synchronously,
   * so the id is noted around that call. */
  private keepMessageId(): void {
    const listener = this.listener as unknown as {
      _handleSingleEventPayload?: (subscription: unknown, payload: unknown, id: string) => void;
    };
    const dispatch = listener._handleSingleEventPayload?.bind(listener);
    if (!dispatch) {
      log.warn('EventSub message ids unavailable: the Twurple internals changed');
      return;
    }
    listener._handleSingleEventPayload = (subscription, payload, id) => {
      this.messageId = id;
      try {
        dispatch(subscription, payload, id);
      } finally {
        this.messageId = undefined;
      }
    };
  }

  connect(): void {
    this.listener.start();
  }

  disconnect(): void {
    this.listener.stop();
  }

  private publish(draft: Draft): void {
    if (this.messageId) draft.data.eventId = this.messageId;
    void publishEvent(this.publisher, draft).catch((err) =>
      log.error('failed to publish EventSub event', { error: err }),
    );
  }

  /** stream.online carries no title or game, so they are looked up for the go-live post. */
  private async publishOnline(draft: Draft): Promise<void> {
    try {
      const info = await Promise.race([
        this.api.channels.getChannelInfoById(draft.source.userId),
        new Promise<null>((resolve) => setTimeout(resolve, 3000, null).unref()),
      ]);
      if (info) draft.data = { ...draft.data, title: info.title, categoryName: info.gameName };
    } catch (err) {
      log.warn('could not look up the stream title', { error: err });
    }
    this.publish(draft);
  }

  /** Use for any subscription needing a scope an older token may lack. Skips it when the scope is
   * missing, and a failure here never stops the other registrations. */
  protected registerScoped(scope: string, register: (l: EventSubWsListener) => unknown): void {
    if (!this.hasScope(scope)) {
      log.info('EventSub subscription off: reconnect Twitch to grant the scope', { scope });
      return;
    }
    try {
      register(this.listener);
    } catch (error) {
      log.error('EventSub registration failed', { scope, error });
    }
  }

  private registerSubscriptions(broadcasterId: string, moderatorId: string): void {
    const l = this.listener;

    this.registerScoped('channel:read:ads', (s) =>
      s.onChannelAdBreakBegin(broadcasterId, (e) => this.publish(normalize.adBegin(e))),
    );
    this.registerScoped('channel:manage:vips', (s) =>
      s.onChannelVipRemove(broadcasterId, (e) => this.publish(normalize.vipRemove(e))),
    );

    l.onChannelFollow(broadcasterId, moderatorId, (e) => this.publish(normalize.follow(e)));
    l.onChannelSubscription(broadcasterId, (e) => this.publish(normalize.subscribe(e)));
    l.onChannelSubscriptionGift(broadcasterId, (e) => this.publish(normalize.subscribeGift(e)));
    l.onChannelSubscriptionMessage(broadcasterId, (e) =>
      this.publish(normalize.subscribeMilestone(e)),
    );
    l.onChannelCheer(broadcasterId, (e) => this.publish(normalize.cheer(e)));
    l.onChannelRaidTo(broadcasterId, (e) => this.publish(normalize.raid(e)));
    l.onChannelRedemptionAdd(broadcasterId, (e) => this.publish(normalize.redemptionAdd(e)));
    l.onStreamOnline(broadcasterId, (e) => void this.publishOnline(normalize.streamOnline(e)));
    l.onStreamOffline(broadcasterId, (e) => this.publish(normalize.streamOffline(e)));
    l.onChannelUpdate(broadcasterId, (e) => this.publish(normalize.channelUpdate(e)));
    // Bans and timeouts come from chat (chat.ts); chat never tells about an unban.
    l.onChannelUnban(broadcasterId, (e) => this.publish(normalize.unban(e)));

    l.onChannelPredictionBegin(broadcasterId, (e) =>
      this.publish(normalize.prediction('prediction.begin', e)),
    );
    l.onChannelPredictionProgress(broadcasterId, (e) =>
      this.publish(normalize.prediction('prediction.progress', e)),
    );
    l.onChannelPredictionLock(broadcasterId, (e) =>
      this.publish(normalize.prediction('prediction.lock', e)),
    );
    l.onChannelPredictionEnd(broadcasterId, (e) =>
      this.publish(normalize.prediction('prediction.end', e)),
    );

    l.onChannelPollBegin(broadcasterId, (e) => this.publish(normalize.poll('poll.begin', e)));
    l.onChannelPollProgress(broadcasterId, (e) => this.publish(normalize.poll('poll.progress', e)));
    l.onChannelPollEnd(broadcasterId, (e) => this.publish(normalize.poll('poll.end', e)));

    l.onChannelHypeTrainBegin(broadcasterId, (e) =>
      this.publish(normalize.hypeTrain('hypetrain.begin', e)),
    );
    l.onChannelHypeTrainProgress(broadcasterId, (e) =>
      this.publish(normalize.hypeTrain('hypetrain.progress', e)),
    );
    l.onChannelHypeTrainEnd(broadcasterId, (e) => {
      this.publish(normalize.hypeTrain('hypetrain.end', e));
      this.publish(normalize.hypeTrainCooldown(e));
    });
  }
}
