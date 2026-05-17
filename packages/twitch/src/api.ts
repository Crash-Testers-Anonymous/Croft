/**
 * Helix wrappers for every outbound operation Phase 3 owns. Core never
 * calls Twitch directly — it dispatches an OutboundCommand over Redis
 * (see commands.ts) which lands here.
 */
import type { TwitchApiClient } from './auth.js';

async function helixJson<T>(api: TwitchApiClient, path: string, init?: RequestInit): Promise<T> {
  const res = await api.request(path, init);
  if (!res.ok) {
    throw new Error(
      `[twitch] Helix ${init?.method ?? 'GET'} ${path} failed: ${res.status} ${await res.text()}`,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function jsonInit(method: string, body: Record<string, unknown>): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

// --- Moderation ---

export async function timeoutUser(
  api: TwitchApiClient,
  broadcasterId: string,
  userId: string,
  durationSeconds: number,
  reason?: string,
): Promise<void> {
  await helixJson(
    api,
    `/moderation/bans?broadcaster_id=${broadcasterId}&moderator_id=${api.userId}`,
    jsonInit('POST', { data: { user_id: userId, duration: durationSeconds, reason } }),
  );
}

export async function banUser(
  api: TwitchApiClient,
  broadcasterId: string,
  userId: string,
  reason?: string,
): Promise<void> {
  await helixJson(
    api,
    `/moderation/bans?broadcaster_id=${broadcasterId}&moderator_id=${api.userId}`,
    jsonInit('POST', { data: { user_id: userId, reason } }),
  );
}

export async function unbanUser(
  api: TwitchApiClient,
  broadcasterId: string,
  userId: string,
): Promise<void> {
  await helixJson(
    api,
    `/moderation/bans?broadcaster_id=${broadcasterId}&moderator_id=${api.userId}&user_id=${userId}`,
    { method: 'DELETE' },
  );
}

export async function deleteMessage(
  api: TwitchApiClient,
  broadcasterId: string,
  messageId?: string,
): Promise<void> {
  const qs = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: api.userId ?? '' });
  if (messageId) qs.set('message_id', messageId);
  await helixJson(api, `/moderation/chat?${qs.toString()}`, { method: 'DELETE' });
}

// --- Channel info / commercial / shoutout / clips ---

export async function updateChannelInfo(
  api: TwitchApiClient,
  broadcasterId: string,
  fields: { title?: string; gameId?: string },
): Promise<void> {
  await helixJson(
    api,
    `/channels?broadcaster_id=${broadcasterId}`,
    jsonInit('PATCH', { title: fields.title, game_id: fields.gameId }),
  );
}

export async function startCommercial(
  api: TwitchApiClient,
  broadcasterId: string,
  length: number,
): Promise<void> {
  await helixJson(
    api,
    '/channels/commercial',
    jsonInit('POST', { broadcaster_id: broadcasterId, length }),
  );
}

export async function sendShoutout(
  api: TwitchApiClient,
  fromBroadcasterId: string,
  toBroadcasterId: string,
): Promise<void> {
  await helixJson(
    api,
    `/chat/shoutouts?from_broadcaster_id=${fromBroadcasterId}&to_broadcaster_id=${toBroadcasterId}&moderator_id=${api.userId}`,
    { method: 'POST' },
  );
}

export async function createClip(
  api: TwitchApiClient,
  broadcasterId: string,
): Promise<{ id: string; editUrl: string }> {
  const result = await helixJson<{ data: Array<{ id: string; edit_url: string }> }>(
    api,
    `/clips?broadcaster_id=${broadcasterId}`,
    { method: 'POST' },
  );
  const clip = result.data[0];
  return { id: clip.id, editUrl: clip.edit_url };
}

// --- Predictions / Polls ---

export async function createPrediction(
  api: TwitchApiClient,
  broadcasterId: string,
  title: string,
  outcomes: string[],
  predictionWindowSeconds: number,
): Promise<unknown> {
  return helixJson(
    api,
    '/predictions',
    jsonInit('POST', {
      broadcaster_id: broadcasterId,
      title,
      outcomes: outcomes.map((t) => ({ title: t })),
      prediction_window: predictionWindowSeconds,
    }),
  );
}

export async function resolvePrediction(
  api: TwitchApiClient,
  broadcasterId: string,
  predictionId: string,
  status: 'RESOLVED' | 'CANCELED' | 'LOCKED',
  winningOutcomeId?: string,
): Promise<unknown> {
  return helixJson(
    api,
    '/predictions',
    jsonInit('PATCH', {
      broadcaster_id: broadcasterId,
      id: predictionId,
      status,
      winning_outcome_id: winningOutcomeId,
    }),
  );
}

export async function createPoll(
  api: TwitchApiClient,
  broadcasterId: string,
  title: string,
  choices: string[],
  durationSeconds: number,
): Promise<unknown> {
  return helixJson(
    api,
    '/polls',
    jsonInit('POST', {
      broadcaster_id: broadcasterId,
      title,
      choices: choices.map((t) => ({ title: t })),
      duration: durationSeconds,
    }),
  );
}

// --- Channel point rewards (REST-facing, see http.ts) ---

export interface HelixReward {
  id: string;
  title: string;
  cost: number;
  prompt: string;
  is_enabled: boolean;
  background_color: string;
  is_user_input_required: boolean;
}

export async function listRewards(
  api: TwitchApiClient,
  broadcasterId: string,
): Promise<HelixReward[]> {
  const result = await helixJson<{ data: HelixReward[] }>(
    api,
    `/channel_points/custom_rewards?broadcaster_id=${broadcasterId}`,
  );
  return result.data;
}

export async function createReward(
  api: TwitchApiClient,
  broadcasterId: string,
  fields: {
    title: string;
    cost: number;
    prompt?: string;
    isUserInputRequired?: boolean;
    backgroundColor?: string;
  },
): Promise<HelixReward> {
  const result = await helixJson<{ data: HelixReward[] }>(
    api,
    `/channel_points/custom_rewards?broadcaster_id=${broadcasterId}`,
    jsonInit('POST', {
      title: fields.title,
      cost: fields.cost,
      prompt: fields.prompt,
      is_user_input_required: fields.isUserInputRequired,
      background_color: fields.backgroundColor,
    }),
  );
  return result.data[0];
}

export async function updateReward(
  api: TwitchApiClient,
  broadcasterId: string,
  rewardId: string,
  fields: Partial<{
    title: string;
    cost: number;
    prompt: string;
    isEnabled: boolean;
    backgroundColor: string;
  }>,
): Promise<HelixReward> {
  const result = await helixJson<{ data: HelixReward[] }>(
    api,
    `/channel_points/custom_rewards?broadcaster_id=${broadcasterId}&id=${rewardId}`,
    jsonInit('PATCH', {
      title: fields.title,
      cost: fields.cost,
      prompt: fields.prompt,
      is_enabled: fields.isEnabled,
      background_color: fields.backgroundColor,
    }),
  );
  return result.data[0];
}

export async function deleteReward(
  api: TwitchApiClient,
  broadcasterId: string,
  rewardId: string,
): Promise<void> {
  await helixJson(
    api,
    `/channel_points/custom_rewards?broadcaster_id=${broadcasterId}&id=${rewardId}`,
    { method: 'DELETE' },
  );
}

export async function updateRedemptionStatus(
  api: TwitchApiClient,
  broadcasterId: string,
  rewardId: string,
  redemptionId: string,
  status: 'FULFILLED' | 'CANCELED',
): Promise<void> {
  await helixJson(
    api,
    `/channel_points/custom_rewards/redemptions?broadcaster_id=${broadcasterId}&reward_id=${rewardId}&id=${redemptionId}`,
    jsonInit('PATCH', { status }),
  );
}
