/**
 * Typed Helix wrappers for every outbound operation Phase 3 owns, built on
 * @twurple/api's ApiClient rather than hand-rolled fetch calls, per PR
 * review. Core never calls Twitch directly — it dispatches an
 * OutboundCommand over Redis (see commands.ts) which lands here.
 *
 * Broadcaster-scoped calls (channel info, commercial, clips, predictions,
 * polls, reward CRUD) resolve to the streamer's own token automatically,
 * since that user is registered on the auth provider. Moderator-scoped
 * calls (ban/timeout/delete/shoutout) explicitly run `asUser(moderatorId, …)`
 * to act as the bot account rather than the broadcaster.
 */
import type { ApiClient, HelixCustomReward } from '@twurple/api';
import type { CommercialLength } from '@twurple/common';

// --- Moderation (acts as moderatorId — the bot account, or streamer if no bot configured) ---

export async function timeoutUser(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
  userId: string,
  durationSeconds: number,
  reason?: string,
): Promise<void> {
  await api.asUser(moderatorId, (ctx) =>
    ctx.moderation.banUser(broadcasterId, { user: userId, duration: durationSeconds, reason }),
  );
}

export async function banUser(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
  userId: string,
  reason?: string,
): Promise<void> {
  await api.asUser(moderatorId, (ctx) =>
    ctx.moderation.banUser(broadcasterId, { user: userId, reason }),
  );
}

export async function unbanUser(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
  userId: string,
): Promise<void> {
  await api.asUser(moderatorId, (ctx) => ctx.moderation.unbanUser(broadcasterId, userId));
}

export async function deleteMessage(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
  messageId?: string,
): Promise<void> {
  await api.asUser(moderatorId, (ctx) =>
    ctx.moderation.deleteChatMessages(broadcasterId, messageId),
  );
}

export async function sendShoutout(
  api: ApiClient,
  fromBroadcasterId: string,
  toBroadcasterId: string,
  moderatorId: string,
): Promise<void> {
  await api.asUser(moderatorId, (ctx) => ctx.chat.shoutoutUser(fromBroadcasterId, toBroadcasterId));
}

// --- Followage / account age (!followage / !accountage chat commands) ---

/** Get Channel Followers requires `moderator:read:followers` on the acting user (the bot, or the
 * streamer acting as their own moderator) — same asUser(moderatorId, ...) pattern as every other
 * moderator-scoped call above. Passing a specific userId filters to just that one relationship;
 * an empty result means they don't follow. */
export async function getFollowDate(
  api: ApiClient,
  broadcasterId: string,
  moderatorId: string,
  targetUserId: string,
): Promise<Date | null> {
  const result = await api.asUser(moderatorId, (ctx) =>
    ctx.channels.getChannelFollowers(broadcasterId, targetUserId),
  );
  return result.data[0]?.followDate ?? null;
}

/** Get Users needs no special scope beyond what a User Access Token already carries — no
 * asUser(moderatorId, ...) needed, same as the broadcaster-scoped calls below. */
export async function getUserCreationDate(api: ApiClient, userId: string): Promise<Date | null> {
  const user = await api.users.getUserById(userId);
  return user?.creationDate ?? null;
}

// --- Channel info / commercial / clips (broadcaster-scoped) ---

/** The id of the game with this name, or the names Twitch finds close to it. */
export async function findGame(
  api: ApiClient,
  name: string,
): Promise<{ id: string } | { close: string[] }> {
  const exact = await api.games.getGameByName(name);
  if (exact) return { id: exact.id };
  const { data } = await api.search.searchCategories(name, { limit: 20 });
  const same = data.find((game) => game.name.toLowerCase() === name.toLowerCase());
  return same ? { id: same.id } : { close: data.slice(0, 5).map((game) => game.name) };
}

export async function updateChannelInfo(
  api: ApiClient,
  broadcasterId: string,
  fields: { title?: string; gameId?: string },
): Promise<void> {
  await api.channels.updateChannelInfo(broadcasterId, {
    title: fields.title,
    gameId: fields.gameId,
  });
}

export async function startCommercial(
  api: ApiClient,
  broadcasterId: string,
  length: number,
): Promise<void> {
  await api.channels.startChannelCommercial(broadcasterId, length as CommercialLength);
}

export async function createClip(api: ApiClient, broadcasterId: string): Promise<{ id: string }> {
  const id = await api.clips.createClip({ channel: broadcasterId });
  return { id };
}

export interface TopClip {
  id: string;
  url: string;
  embedUrl: string;
  title: string;
  creatorDisplayName: string;
  views: number;
  createdAt: string;
  thumbnailUrl: string;
  durationSeconds: number;
}

/** Powers the clips-overlay's Twitch half (see packages/overlays/src/clips.ts) — Twitch's own
 * Clips API is the source of truth here, nothing gets persisted locally (unlike the overlay's
 * OTHER half, locally-uploaded clip_uploads rows), so this is a live fetch on every overlay
 * load/refresh rather than a cached table. Twitch clips have no orientation metadata of their own
 * (they're always cut from the broadcaster's own landscape stream) — the overlay's
 * `?orientation=vertical` filter only ever narrows the locally-uploaded pool, never this one. */
export async function getTopClips(
  api: ApiClient,
  broadcasterId: string,
  limit: number,
): Promise<TopClip[]> {
  const result = await api.clips.getClipsForBroadcaster(broadcasterId, { limit });
  return result.data.map((clip) => ({
    id: clip.id,
    url: clip.url,
    embedUrl: clip.embedUrl,
    title: clip.title,
    creatorDisplayName: clip.creatorDisplayName,
    views: clip.views,
    createdAt: clip.creationDate.toISOString(),
    thumbnailUrl: clip.thumbnailUrl,
    durationSeconds: clip.duration,
  }));
}

/** What the shoutout card shows: picture, last category and one of their clips at random. */
export async function getShoutoutInfo(api: ApiClient, login: string) {
  const user = await api.users.getUserByName(login);
  if (!user) return null;
  // Each part is optional: a failing clips call must not take the picture and game with it.
  const [channel, clips] = await Promise.all([
    api.channels.getChannelInfoById(user.id).catch(() => null),
    api.clips.getClipsForBroadcaster(user.id, { limit: 20 }).catch(() => ({ data: [] })),
  ]);
  const clip = clips.data[Math.floor(Math.random() * clips.data.length)];
  return {
    displayName: user.displayName,
    avatarUrl: user.profilePictureUrl,
    game: channel?.gameName ?? '',
    clip: clip ? { embedUrl: clip.embedUrl, title: clip.title, seconds: clip.duration } : null,
  };
}

// --- Predictions / Polls (broadcaster-scoped) ---

export async function createPrediction(
  api: ApiClient,
  broadcasterId: string,
  title: string,
  outcomes: string[],
  predictionWindowSeconds: number,
): Promise<void> {
  await api.predictions.createPrediction(broadcasterId, {
    title,
    outcomes,
    autoLockAfter: predictionWindowSeconds,
  });
}

export async function resolvePrediction(
  api: ApiClient,
  broadcasterId: string,
  predictionId: string,
  status: 'RESOLVED' | 'CANCELED' | 'LOCKED',
  winningOutcomeId?: string,
): Promise<void> {
  if (status === 'LOCKED') {
    await api.predictions.lockPrediction(broadcasterId, predictionId);
    return;
  }
  if (status === 'CANCELED') {
    await api.predictions.cancelPrediction(broadcasterId, predictionId);
    return;
  }
  if (!winningOutcomeId) throw new Error('winningOutcomeId is required to resolve a prediction');
  await api.predictions.resolvePrediction(broadcasterId, predictionId, winningOutcomeId);
}

export async function createPoll(
  api: ApiClient,
  broadcasterId: string,
  title: string,
  choices: string[],
  durationSeconds: number,
): Promise<void> {
  await api.polls.createPoll(broadcasterId, { title, choices, duration: durationSeconds });
}

// --- Channel point rewards (REST-facing, see http.ts; broadcaster-scoped) ---

export async function listRewards(
  api: ApiClient,
  broadcasterId: string,
): Promise<HelixCustomReward[]> {
  return api.channelPoints.getCustomRewards(broadcasterId);
}

export async function createReward(
  api: ApiClient,
  broadcasterId: string,
  fields: {
    title: string;
    cost: number;
    prompt?: string;
    isUserInputRequired?: boolean;
    backgroundColor?: string;
    enabled?: boolean;
    /** Seconds before anyone can redeem it again; Twitch greys it out until then. */
    cooldownSeconds?: number;
    /** Redemptions count as done at once instead of waiting in the queue. */
    autoFulfill?: boolean;
  },
): Promise<HelixCustomReward> {
  return api.channelPoints.createCustomReward(broadcasterId, {
    title: fields.title,
    cost: fields.cost,
    prompt: fields.prompt,
    userInputRequired: fields.isUserInputRequired,
    backgroundColor: fields.backgroundColor,
    isEnabled: fields.enabled,
    globalCooldown: fields.cooldownSeconds || undefined,
    autoFulfill: fields.autoFulfill,
  });
}

export async function updateReward(
  api: ApiClient,
  broadcasterId: string,
  rewardId: string,
  fields: Partial<{
    title: string;
    cost: number;
    prompt: string;
    isEnabled: boolean;
    backgroundColor: string;
  }>,
): Promise<HelixCustomReward> {
  return api.channelPoints.updateCustomReward(broadcasterId, rewardId, {
    title: fields.title,
    cost: fields.cost,
    prompt: fields.prompt,
    isEnabled: fields.isEnabled,
    backgroundColor: fields.backgroundColor,
  });
}

export async function deleteReward(
  api: ApiClient,
  broadcasterId: string,
  rewardId: string,
): Promise<void> {
  await api.channelPoints.deleteCustomReward(broadcasterId, rewardId);
}

export async function updateRedemptionStatus(
  api: ApiClient,
  broadcasterId: string,
  rewardId: string,
  redemptionId: string,
  status: 'FULFILLED' | 'CANCELED',
): Promise<void> {
  await api.channelPoints.updateRedemptionStatusByIds(
    broadcasterId,
    rewardId,
    [redemptionId],
    status,
  );
}

/**
 * Sets a redemption to fulfilled or cancelled (Twitch then returns the points), safe to repeat: when
 * Twitch refuses, it looks whether it already has that status. `error: 'refused'` means it cannot be
 * done: only UNFULFILLED redemptions of a reward made by this app can change (404 and 403).
 * `'no permission'` is Twitch's 401 for a missing scope. A network problem throws instead.
 */
export async function settleRedemption(
  api: ApiClient,
  broadcasterId: string,
  rewardId: string,
  redemptionId: string,
  status: 'FULFILLED' | 'CANCELED',
): Promise<{ ok: boolean; error?: string }> {
  try {
    await updateRedemptionStatus(api, broadcasterId, rewardId, redemptionId, status);
    return { ok: true };
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code === undefined || code >= 500 || code === 429) throw err;
    if (code === 401) return { ok: false, error: 'no permission' };
    const now = await api.channelPoints
      .getRedemptionById(broadcasterId, rewardId, redemptionId)
      .catch(() => null);
    const already = status === 'CANCELED' ? now?.isCanceled : now?.isFulfilled;
    return already ? { ok: true } : { ok: false, error: 'refused' };
  }
}
