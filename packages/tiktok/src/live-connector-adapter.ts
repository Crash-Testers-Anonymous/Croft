import { EventEmitter } from 'node:events';
import { TikTokLiveConnection } from 'tiktok-live-connector';
import type {
  TikTokAdapter,
  TikTokAdapterEventMap,
  TikTokConnectOptions,
  TikTokUser,
} from './adapter.js';

/**
 * Raw TikTok user objects vary by library version and by which proto field
 * happened to be populated for a given message. `displayId` is the @handle
 * on the modern connection; `uniqueId` is the same thing under the older
 * flattened shape some docs/examples still show. Fall back through both.
 */
function toUser(raw: unknown): TikTokUser {
  const r = (raw ?? {}) as Record<string, unknown>;
  const userId = String(r.id ?? r.userId ?? 'unknown');
  const username = String(r.uniqueId ?? r.displayId ?? userId);
  const displayName = String(r.nickname ?? username);
  const avatarThumb = r.avatarThumb as { urlList?: string[] } | undefined;
  const avatarMedium = r.avatarMedium as { urlList?: string[] } | undefined;
  const avatarUrl = avatarThumb?.urlList?.[0] ?? avatarMedium?.urlList?.[0];
  return { userId, username, displayName, avatarUrl };
}

/** Concrete TikTokAdapter backed by the `tiktok-live-connector` package. */
/** TikTok's id of a WebCast message, where the library passes one on. */
function messageId(data: Record<string, unknown>): string | undefined {
  const common = data.common as { msgId?: unknown } | undefined;
  const id = data.msgId ?? common?.msgId;
  return id ? String(id) : undefined;
}

export class LiveConnectorAdapter implements TikTokAdapter {
  private connection: TikTokLiveConnection | null = null;
  private readonly emitter = new EventEmitter();

  isConnected(): boolean {
    return this.connection?.isConnected ?? false;
  }

  async checkIsLive(): Promise<boolean> {
    if (!this.connection) return false;
    return this.connection.fetchIsLive();
  }

  on<K extends keyof TikTokAdapterEventMap>(event: K, handler: TikTokAdapterEventMap[K]): void {
    this.emitter.on(event, handler as (...args: unknown[]) => void);
  }

  async connect(username: string, options: TikTokConnectOptions = {}): Promise<void> {
    const connection = new TikTokLiveConnection(username, {
      ...(options.sessionId
        ? {
            session: {
              cookie: {
                type: 'cookie',
                value: { sessionId: options.sessionId, ttTargetIdc: options.ttTargetIdc ?? '' },
              },
            },
          }
        : {}),
    });
    // TikTokLiveConnection's declared type builds its EventEmitter base from a
    // runtime mixin (`new () => TypedEventEmitter<...>`), which the package's
    // own .d.ts fails to surface as instance members — `.on` type-checks as
    // missing even though it exists at runtime. Single documented cast here
    // rather than sprinkling `as any` at every call site below.
    const connectionEvents = connection as unknown as EventEmitter;

    connectionEvents.on('chat', (data: unknown) => {
      const d = data as Record<string, unknown>;
      this.emitter.emit('chat', {
        user: toUser(d.user),
        content: String(d.content ?? ''),
        msgId: messageId(d),
      });
    });

    connectionEvents.on('gift', (data: unknown) => {
      const d = data as Record<string, unknown>;
      // giftDetails is the modern connection's convenience field (see README);
      // fall back to the raw `gift` proto field in case a version drops it.
      const details = (d.giftDetails ?? d.gift ?? {}) as Record<string, unknown>;
      const giftType = Number(details.giftType ?? (details.combo ? 1 : 0));
      const repeatEnd = giftType !== 1 || Boolean(d.repeatEnd);
      this.emitter.emit('gift', {
        user: toUser(d.user),
        giftId: String(d.giftId ?? ''),
        giftName: String(details.giftName ?? details.name ?? 'unknown'),
        diamondCount: Number(details.diamondCount ?? 0),
        repeatCount: Number(d.repeatCount ?? 1),
        repeatEnd,
        msgId: messageId(d),
        groupId: String(d.groupId ?? `${d.giftId ?? ''}:${(d.user as { id?: string })?.id ?? ''}`),
      });
    });

    // No distinct WebcastFollowMessage/WebcastShareMessage exists on the wire —
    // both land as 'social', disambiguated by `action`/`shareType`.
    connectionEvents.on('social', (data: unknown) => {
      const d = data as Record<string, unknown>;
      const user = toUser(d.user);
      if (d.action === 'follow') {
        this.emitter.emit('follow', { user, msgId: messageId(d) });
      } else if (d.shareType || d.shareTarget) {
        this.emitter.emit('share', { user });
      }
    });

    connectionEvents.on('like', (data: unknown) => {
      const d = data as Record<string, unknown>;
      this.emitter.emit('like', {
        user: toUser(d.user),
        likeCount: Number(d.likeCount ?? d.count ?? 0),
        totalLikeCount: d.totalLikeCount !== undefined ? Number(d.totalLikeCount) : undefined,
      });
    });

    // TikTok's WebCast protocol only pushes join notifications — there is no
    // corresponding "viewer left" message, unlike Twitch/YouTube presence
    // events. viewer.leave is intentionally never emitted by this adapter.
    connectionEvents.on('member', (data: unknown) => {
      const d = data as Record<string, unknown>;
      this.emitter.emit('viewerJoin', { user: toUser(d.user) });
    });

    connectionEvents.on('roomUser', (data: unknown) => {
      const d = data as Record<string, unknown>;
      this.emitter.emit('roomUser', { viewerCount: Number(d.viewerCount ?? d.total ?? 0) });
    });

    connectionEvents.on('streamEnd', (data: unknown) => {
      const d = data as Record<string, unknown>;
      this.emitter.emit('streamEnd', {
        reason: d.action !== undefined ? String(d.action) : undefined,
      });
    });

    connectionEvents.on('disconnected', () => this.emitter.emit('disconnected'));
    connectionEvents.on('error', (err: unknown) =>
      this.emitter.emit('error', err instanceof Error ? err : new Error(String(err))),
    );

    this.connection = connection;
    await connection.connect();
    this.emitter.emit('connected');
  }

  async disconnect(): Promise<void> {
    await this.connection?.disconnect();
    this.connection = null;
  }
}
