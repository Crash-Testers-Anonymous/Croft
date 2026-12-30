/** Test doubles shared by the twitch-tools tests. Nothing here reaches a real service. */
import { vi } from 'vitest';
import type { ChatSettings } from './twitch-api.js';

export const CHAT_BEFORE: ChatSettings = {
  emoteOnly: false,
  followerOnly: true,
  followerOnlyMinutes: 10,
  subscriberOnly: false,
  slow: false,
  slowSeconds: null,
  uniqueChat: true,
};

export function fakeTwitch() {
  return {
    followedLive: vi.fn().mockResolvedValue([]),
    findUser: vi.fn(async (login: string) => ({ id: `id-${login}`, login, name: login })),
    startRaid: vi.fn().mockResolvedValue(undefined),
    cancelRaid: vi.fn().mockResolvedValue(undefined),
    adSchedule: vi.fn().mockResolvedValue({ nextAdAt: null, durationSeconds: 0 }),
    getShield: vi.fn().mockResolvedValue(false),
    setShield: vi.fn().mockResolvedValue(undefined),
    getChatSettings: vi.fn().mockResolvedValue(CHAT_BEFORE),
    setChatSettings: vi.fn().mockResolvedValue(undefined),
    ban: vi.fn().mockResolvedValue(undefined),
    unban: vi.fn().mockResolvedValue(undefined),
    isVip: vi.fn().mockResolvedValue(false),
    addVip: vi.fn().mockResolvedValue(undefined),
    removeVip: vi.fn().mockResolvedValue(undefined),
    setRedemption: vi.fn().mockResolvedValue(undefined),
    rewards: vi.fn().mockResolvedValue([]),
    createReward: vi.fn(),
    setRewardEnabled: vi.fn(),
    deleteReward: vi.fn().mockResolvedValue(undefined),
  };
}
