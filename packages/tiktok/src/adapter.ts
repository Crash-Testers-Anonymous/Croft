/**
 * Adapter contract wrapping whatever library actually speaks TikTok's
 * WebCast protocol. tiktok-live-connector is unofficial and reverse
 * engineered — its event/field names have already shifted across major
 * versions (WebcastPushConnection -> TikTokLiveConnection, gift ->
 * giftDetails, etc.). Every service file outside live-connector-adapter.ts
 * depends only on the types below, so swapping libraries later means
 * writing a new adapter, not touching connection-manager or normalize.
 */

export interface TikTokUser {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

export interface TikTokChatEvent {
  user: TikTokUser;
  content: string;
  msgId?: string;
}

export interface TikTokGiftEvent {
  user: TikTokUser;
  giftId: string;
  giftName: string;
  diamondCount: number;
  repeatCount: number;
  /** True when this is the final event of a combo streak (or the gift isn't comboable at all). */
  repeatEnd: boolean;
  /** Groups the ticks of one combo streak together; used as the dedup key upstream. */
  groupId: string;
  msgId?: string;
}

export interface TikTokFollowEvent {
  user: TikTokUser;
  msgId?: string;
}

export interface TikTokShareEvent {
  user: TikTokUser;
}

export interface TikTokLikeEvent {
  user: TikTokUser;
  likeCount: number;
  totalLikeCount?: number;
}

export interface TikTokViewerJoinEvent {
  user: TikTokUser;
}

export interface TikTokRoomUserEvent {
  viewerCount: number;
}

export interface TikTokStreamEndEvent {
  reason?: string;
}

export interface TikTokAdapterEventMap {
  connected: () => void;
  disconnected: (reason?: string) => void;
  error: (error: Error) => void;
  chat: (event: TikTokChatEvent) => void;
  gift: (event: TikTokGiftEvent) => void;
  follow: (event: TikTokFollowEvent) => void;
  share: (event: TikTokShareEvent) => void;
  like: (event: TikTokLikeEvent) => void;
  viewerJoin: (event: TikTokViewerJoinEvent) => void;
  roomUser: (event: TikTokRoomUserEvent) => void;
  streamEnd: (event: TikTokStreamEndEvent) => void;
}

export interface TikTokConnectOptions {
  /** `sessionid` cookie value — lets the connection reach accounts with restrictions. Optional. */
  sessionId?: string;
  ttTargetIdc?: string;
}

export interface TikTokAdapter {
  connect(username: string, options?: TikTokConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  /**
   * Authoritative "is this room actually live right now" check, independent of the WebSocket
   * connection's own state — `isConnected()` reflects whether the socket is open, not whether
   * the broadcast is still running. tiktok-live-connector's WebCast protocol doesn't reliably
   * emit a 'disconnected'/'streamEnd' event for every way a stream can end (app killed, network
   * drop mid-stream, etc.), so a socket can sit open and "connected" indefinitely after the
   * streamer actually went offline. Returns false if there's no active connection to check.
   */
  checkIsLive(): Promise<boolean>;
  on<K extends keyof TikTokAdapterEventMap>(event: K, handler: TikTokAdapterEventMap[K]): void;
}
