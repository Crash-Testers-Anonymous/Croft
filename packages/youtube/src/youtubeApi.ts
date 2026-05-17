/**
 * Thin fetch wrapper over the YouTube Data API v3 / Live Chat endpoints this
 * connector needs. No googleapis SDK dependency — the surface area is small
 * enough that a typed fetch wrapper is simpler to reason about and lighter
 * to build than pulling in the full generated client.
 */
const API_BASE = 'https://www.googleapis.com/youtube/v3';

export class YoutubeApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    message: string,
  ) {
    super(message);
    this.name = 'YoutubeApiError';
  }
}

async function apiFetch<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      authorization: `Bearer ${accessToken}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new YoutubeApiError(
      res.status,
      body,
      `YouTube API ${init.method ?? 'GET'} ${path} failed: ${res.status} ${body}`,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function isQuotaError(err: unknown): boolean {
  return (
    err instanceof YoutubeApiError &&
    err.status === 403 &&
    /quotaExceeded|rateLimitExceeded|userRateLimitExceeded/.test(err.body)
  );
}

export function isChatEndedError(err: unknown): boolean {
  return (
    err instanceof YoutubeApiError &&
    (err.status === 404 || err.status === 403) &&
    /liveChatEnded|liveChatNotFound|liveChatDisabled/.test(err.body)
  );
}

// --- Broadcasts ---

interface LiveBroadcastListResponse {
  items?: Array<{ id: string; snippet?: { liveChatId?: string; title?: string } }>;
}

export interface ActiveBroadcast {
  id: string;
  liveChatId: string;
}

/** Finds the authenticated (streamer) channel's currently-live broadcast, if any. */
export async function findActiveBroadcast(accessToken: string): Promise<ActiveBroadcast | null> {
  const json = await apiFetch<LiveBroadcastListResponse>(
    accessToken,
    '/liveBroadcasts?part=snippet&broadcastStatus=active&broadcastType=all&maxResults=1',
  );
  const item = json.items?.[0];
  if (!item?.snippet?.liveChatId) return null;
  return { id: item.id, liveChatId: item.snippet.liveChatId };
}

// --- Live Chat messages ---

export interface LiveChatMessageItem {
  id: string;
  snippet?: Record<string, unknown> & { type?: string };
  authorDetails?: {
    channelId?: string;
    displayName?: string;
    profileImageUrl?: string;
    isChatModerator?: boolean;
    isChatOwner?: boolean;
    isChatSponsor?: boolean;
  };
}

interface LiveChatMessageListResponse {
  items?: LiveChatMessageItem[];
  nextPageToken?: string;
  pollingIntervalMillis?: number;
}

export interface LiveChatPage {
  items: LiveChatMessageItem[];
  nextPageToken?: string;
  pollingIntervalMillis: number;
}

export async function listLiveChatMessages(
  accessToken: string,
  liveChatId: string,
  pageToken?: string,
): Promise<LiveChatPage> {
  const params = new URLSearchParams({ liveChatId, part: 'snippet,authorDetails' });
  if (pageToken) params.set('pageToken', pageToken);
  const json = await apiFetch<LiveChatMessageListResponse>(
    accessToken,
    `/liveChat/messages?${params}`,
  );
  return {
    items: json.items ?? [],
    nextPageToken: json.nextPageToken,
    pollingIntervalMillis: json.pollingIntervalMillis ?? 5000,
  };
}

export async function insertLiveChatMessage(
  accessToken: string,
  liveChatId: string,
  text: string,
): Promise<void> {
  await apiFetch(accessToken, '/liveChat/messages?part=snippet', {
    method: 'POST',
    body: JSON.stringify({
      snippet: {
        liveChatId,
        type: 'textMessageEvent',
        textMessageDetails: { messageText: text },
      },
    }),
  });
}

export async function deleteLiveChatMessage(accessToken: string, messageId: string): Promise<void> {
  await apiFetch(accessToken, `/liveChat/messages?id=${encodeURIComponent(messageId)}`, {
    method: 'DELETE',
  });
}

// --- Live Chat bans ---

interface LiveChatBanResource {
  id: string;
}

export async function insertLiveChatBan(
  accessToken: string,
  liveChatId: string,
  bannedChannelId: string,
  opts: { type: 'permanent' | 'temporary'; durationSeconds?: number },
): Promise<LiveChatBanResource> {
  const snippet: Record<string, unknown> = {
    liveChatId,
    type: opts.type,
    bannedUserDetails: { channelId: bannedChannelId },
  };
  if (opts.type === 'temporary') {
    snippet.banDurationSeconds = String(opts.durationSeconds ?? 300);
  }
  return apiFetch<LiveChatBanResource>(accessToken, '/liveChat/bans?part=snippet', {
    method: 'POST',
    body: JSON.stringify({ snippet }),
  });
}

export async function deleteLiveChatBan(accessToken: string, banId: string): Promise<void> {
  await apiFetch(accessToken, `/liveChat/bans?id=${encodeURIComponent(banId)}`, {
    method: 'DELETE',
  });
}

// --- Stream info (title/description live on the broadcast; category lives on the underlying video) ---

interface LiveBroadcastGetResponse {
  items?: Array<{ id: string; snippet?: Record<string, unknown> }>;
}

export interface StreamInfoUpdate {
  title?: string;
  description?: string;
  categoryId?: string;
}

/**
 * The Data API's `update` calls replace the whole `snippet` part, so a
 * partial update has to read-modify-write rather than PATCH. Title/
 * description live on liveBroadcasts; category lives on the underlying
 * Video resource (broadcast id === video id) via videos.update.
 */
export async function updateStreamInfo(
  accessToken: string,
  broadcastId: string,
  fields: StreamInfoUpdate,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (fields.title !== undefined || fields.description !== undefined) {
    tasks.push(
      (async () => {
        const current = await apiFetch<LiveBroadcastGetResponse>(
          accessToken,
          `/liveBroadcasts?part=snippet&id=${encodeURIComponent(broadcastId)}`,
        );
        const snippet = current.items?.[0]?.snippet ?? {};
        const merged = {
          ...snippet,
          ...(fields.title !== undefined ? { title: fields.title } : {}),
          ...(fields.description !== undefined ? { description: fields.description } : {}),
        };
        await apiFetch(accessToken, '/liveBroadcasts?part=snippet', {
          method: 'PUT',
          body: JSON.stringify({ id: broadcastId, snippet: merged }),
        });
      })(),
    );
  }

  if (fields.categoryId !== undefined) {
    tasks.push(
      (async () => {
        const current = await apiFetch<LiveBroadcastGetResponse>(
          accessToken,
          `/videos?part=snippet&id=${encodeURIComponent(broadcastId)}`,
        );
        const snippet = current.items?.[0]?.snippet;
        if (!snippet) {
          throw new Error(`videos.list returned no snippet for broadcast/video ${broadcastId}`);
        }
        const merged = { ...snippet, categoryId: fields.categoryId };
        await apiFetch(accessToken, '/videos?part=snippet', {
          method: 'PUT',
          body: JSON.stringify({ id: broadcastId, snippet: merged }),
        });
      })(),
    );
  }

  await Promise.all(tasks);
}
