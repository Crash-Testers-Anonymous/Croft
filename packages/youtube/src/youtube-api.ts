/**
 * Wraps the calls this connector needs against googleapis' generated
 * `youtube_v3.Youtube` client (auth handled per-account by the OAuth2Client
 * in google-auth.ts) — normalizes response shapes and classifies errors,
 * rather than hand-rolling the Data API surface over raw fetch.
 */
import type { youtube_v3 } from '@googleapis/youtube';
import type { GaxiosError } from 'gaxios';

function apiErrorReasons(err: unknown): string[] {
  const gaxiosErr = err as Partial<GaxiosError>;
  const errors = gaxiosErr.response?.data?.error?.errors as Array<{ reason?: string }> | undefined;
  return errors?.map((e) => e.reason ?? '') ?? [];
}

export function isQuotaError(err: unknown): boolean {
  return apiErrorReasons(err).some((r) =>
    /quotaExceeded|rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/.test(r),
  );
}

export function isChatEndedError(err: unknown): boolean {
  return apiErrorReasons(err).some((r) =>
    /liveChatEnded|liveChatNotFound|liveChatDisabled/.test(r),
  );
}

// --- Broadcasts ---

export interface ActiveBroadcast {
  id: string;
  liveChatId: string;
  title?: string;
  startedAt?: string;
}

/** Finds the authenticated (streamer) channel's currently-live broadcasts (up to 10). */
export async function findActiveBroadcasts(
  youtube: youtube_v3.Youtube,
): Promise<ActiveBroadcast[]> {
  const res = await youtube.liveBroadcasts.list({
    part: ['snippet'],
    broadcastStatus: 'active',
    broadcastType: 'all',
    maxResults: 10,
  });
  const items = res.data.items ?? [];
  const broadcasts: ActiveBroadcast[] = [];
  for (const item of items) {
    if (item.id && item.snippet?.liveChatId) {
      broadcasts.push({
        id: item.id,
        liveChatId: item.snippet.liveChatId,
        title: item.snippet.title ?? undefined,
        startedAt: item.snippet.actualStartTime ?? undefined,
      });
    }
  }
  return broadcasts;
}

// --- Live Chat messages ---

export type LiveChatMessageItem = youtube_v3.Schema$LiveChatMessage;

export interface LiveChatPage {
  items: LiveChatMessageItem[];
  nextPageToken?: string;
  pollingIntervalMillis: number;
}

export async function listLiveChatMessages(
  youtube: youtube_v3.Youtube,
  liveChatId: string,
  pageToken?: string,
): Promise<LiveChatPage> {
  const res = await youtube.liveChatMessages.list({
    liveChatId,
    part: ['snippet', 'authorDetails'],
    pageToken,
  });
  return {
    items: res.data.items ?? [],
    nextPageToken: res.data.nextPageToken ?? undefined,
    pollingIntervalMillis: res.data.pollingIntervalMillis ?? 5000,
  };
}

const postingChannelIds = new Set<string>();

/** True for a channel this process has posted chat as. */
export function isPostingChannel(channelId: string): boolean {
  return postingChannelIds.has(channelId);
}

export async function insertLiveChatMessage(
  youtube: youtube_v3.Youtube,
  liveChatId: string,
  text: string,
): Promise<void> {
  const res = await youtube.liveChatMessages.insert({
    part: ['snippet'],
    requestBody: {
      snippet: {
        liveChatId,
        type: 'textMessageEvent',
        textMessageDetails: { messageText: text },
      },
    },
  });
  // Google's sign-in id is not the channel id chat shows, so learn it from our own post.
  const channelId = res?.data?.snippet?.authorChannelId;
  if (channelId) postingChannelIds.add(channelId);
}

export async function deleteLiveChatMessage(
  youtube: youtube_v3.Youtube,
  messageId: string,
): Promise<void> {
  await youtube.liveChatMessages.delete({ id: messageId });
}

// --- Live Chat bans ---

export async function insertLiveChatBan(
  youtube: youtube_v3.Youtube,
  liveChatId: string,
  bannedChannelId: string,
  opts: { type: 'permanent' | 'temporary'; durationSeconds?: number },
): Promise<{ id: string }> {
  const res = await youtube.liveChatBans.insert({
    part: ['snippet'],
    requestBody: {
      snippet: {
        liveChatId,
        type: opts.type,
        bannedUserDetails: { channelId: bannedChannelId },
        ...(opts.type === 'temporary'
          ? { banDurationSeconds: String(opts.durationSeconds ?? 300) }
          : {}),
      },
    },
  });
  if (!res.data.id) throw new Error('liveChatBans.insert returned no ban id');
  return { id: res.data.id };
}

export async function deleteLiveChatBan(youtube: youtube_v3.Youtube, banId: string): Promise<void> {
  await youtube.liveChatBans.delete({ id: banId });
}

// --- Channel lookup (!accountage) ---

/** A YouTube chat event's source.userId is already the channelId (see events.ts's normalizeChat
 * — `author?.channelId`), so this needs no separate username→id resolution the way Twitch's
 * getFollowDate/getUserCreationDate do. */
export async function getChannelCreationDate(
  youtube: youtube_v3.Youtube,
  channelId: string,
): Promise<Date | null> {
  const res = await youtube.channels.list({ part: ['snippet'], id: [channelId] });
  const publishedAt = res.data.items?.[0]?.snippet?.publishedAt;
  return publishedAt ? new Date(publishedAt) : null;
}

// --- Stream info (title/description live on the broadcast; category lives on the underlying video) ---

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
  youtube: youtube_v3.Youtube,
  broadcastId: string,
  fields: StreamInfoUpdate,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (fields.title !== undefined || fields.description !== undefined) {
    tasks.push(
      (async () => {
        const current = await youtube.liveBroadcasts.list({
          part: ['snippet'],
          id: [broadcastId],
        });
        const snippet = current.data.items?.[0]?.snippet ?? {};
        await youtube.liveBroadcasts.update({
          part: ['snippet'],
          requestBody: {
            id: broadcastId,
            snippet: {
              ...snippet,
              ...(fields.title !== undefined ? { title: fields.title } : {}),
              ...(fields.description !== undefined ? { description: fields.description } : {}),
            },
          },
        });
      })(),
    );
  }

  if (fields.categoryId !== undefined) {
    tasks.push(
      (async () => {
        const current = await youtube.videos.list({ part: ['snippet'], id: [broadcastId] });
        const snippet = current.data.items?.[0]?.snippet;
        if (!snippet) {
          throw new Error(`videos.list returned no snippet for broadcast/video ${broadcastId}`);
        }
        await youtube.videos.update({
          part: ['snippet'],
          requestBody: { id: broadcastId, snippet: { ...snippet, categoryId: fields.categoryId } },
        });
      })(),
    );
  }

  await Promise.all(tasks);
}
