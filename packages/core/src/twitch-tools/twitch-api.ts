/**
 * core's client for the twitch service's /tools routes (packages/twitch/src/tools-routes.ts).
 * Same bearer-token-over-the-cluster-network convention as overlays' twitch-client.ts.
 */
export interface ChatSettings {
  emoteOnly: boolean;
  followerOnly: boolean;
  followerOnlyMinutes: number | null;
  subscriberOnly: boolean;
  slow: boolean;
  slowSeconds: number | null;
  uniqueChat: boolean;
}

export interface LiveChannel {
  userId: string;
  login: string;
  name: string;
  game: string;
  title: string;
  viewers: number;
}

/** A channel-point reward that Croft made on Twitch. */
export interface ChannelReward {
  id: number;
  title: string;
  cost: number;
  prompt: string | null;
  enabled: boolean;
}

export interface NewChannelReward {
  title: string;
  cost: number;
  prompt?: string;
  backgroundColor?: string;
  enabled?: boolean;
  cooldownSeconds?: number;
  autoFulfill?: boolean;
}

export interface TwitchTools {
  followedLive(): Promise<LiveChannel[]>;
  findUser(login: string): Promise<{ id: string; login: string; name: string } | null>;
  startRaid(toId: string): Promise<void>;
  cancelRaid(): Promise<void>;
  adSchedule(): Promise<{ nextAdAt: string | null; durationSeconds: number }>;
  getShield(): Promise<boolean>;
  setShield(active: boolean): Promise<void>;
  getChatSettings(): Promise<ChatSettings>;
  setChatSettings(settings: ChatSettings): Promise<void>;
  /** A timeout when seconds are given, else a permanent ban. */
  ban(userId: string, reason: string, seconds?: number): Promise<void>;
  unban(userId: string): Promise<void>;
  isVip(userId: string): Promise<boolean>;
  addVip(userId: string): Promise<void>;
  removeVip(userId: string): Promise<void>;
  setRedemption(
    rewardId: string,
    redemptionId: string,
    status: 'fulfilled' | 'canceled',
  ): Promise<void>;
  rewards(): Promise<ChannelReward[]>;
  createReward(reward: NewChannelReward): Promise<ChannelReward>;
  setRewardEnabled(id: number, enabled: boolean): Promise<ChannelReward>;
  deleteReward(id: number): Promise<void>;
}

/** `answered` is false when we never heard back, so the call may or may not have happened. */
export class TwitchError extends Error {
  constructor(
    message: string,
    readonly answered: boolean,
  ) {
    super(message);
    this.name = 'TwitchError';
  }
}

const TIMEOUT_MS = 8_000;

export function httpTwitchTools(
  baseUrl = process.env.TWITCH_URL ?? 'http://twitch:4001',
  token = process.env.SERVICE_TOKEN,
  fetchImpl: typeof fetch = fetch,
): TwitchTools {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new TwitchError('The Twitch service did not answer.', false);
    }
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok)
      throw new TwitchError(
        json?.error ?? `Twitch request failed (${res.status})`,
        res.status !== 504,
      );
    return json as T;
  }

  const call = <T>(method: string, path: string, body?: unknown) =>
    request<T>(method, `/tools${path}`, body);
  const id = encodeURIComponent;
  return {
    followedLive: () => call('GET', '/followed-live'),
    findUser: async (login) =>
      (
        await call<{ user: { id: string; login: string; name: string } | null }>(
          'GET',
          `/users/${id(login)}`,
        )
      ).user,
    startRaid: async (toId) => void (await call('POST', '/raid', { toId })),
    cancelRaid: async () => void (await call('DELETE', '/raid')),
    adSchedule: () => call('GET', '/ads'),
    getShield: async () => (await call<{ active: boolean }>('GET', '/shield')).active,
    setShield: async (active) => void (await call('PUT', '/shield', { active })),
    getChatSettings: () => call('GET', '/chat-settings'),
    setChatSettings: async (settings) => void (await call('PATCH', '/chat-settings', settings)),
    ban: async (userId, reason, seconds) =>
      void (await call('POST', '/ban', { userId, reason, durationSeconds: seconds })),
    unban: async (userId) => void (await call('DELETE', `/ban/${id(userId)}`)),
    isVip: async (userId) => (await call<{ vip: boolean }>('GET', `/vips/${id(userId)}`)).vip,
    addVip: async (userId) => void (await call('POST', '/vips', { userId })),
    removeVip: async (userId) => void (await call('DELETE', `/vips/${id(userId)}`)),
    setRedemption: async (rewardId, redemptionId, status) =>
      void (await call('POST', '/redemptions', { rewardId, redemptionId, status })),
    rewards: () => request('GET', '/rewards'),
    createReward: (reward) => request('POST', '/rewards', reward),
    setRewardEnabled: (rewardId, enabled) => request('PUT', `/rewards/${rewardId}`, { enabled }),
    deleteReward: async (rewardId) => void (await request('DELETE', `/rewards/${rewardId}`)),
  };
}
