import { describe, expect, it } from 'vitest';
import {
  normalizeAvatarSettings,
  normalizeCatchSettings,
  normalizeDropSettings,
} from './screen-games.js';

describe('screen game settings', () => {
  it('is off by default for all three games', () => {
    expect(normalizeCatchSettings(undefined).enabled).toBe(false);
    expect(normalizeDropSettings(undefined).enabled).toBe(false);
    expect(normalizeAvatarSettings(undefined).enabled).toBe(false);
  });

  it('clamps numbers and ignores junk', () => {
    const s = normalizeCatchSettings({
      enabled: 'yes',
      intervalMinutes: 0,
      durationSeconds: 100_000,
      maxDexId: 'abc',
      balls: { poke: { cost: -5, rate: 7 } },
    });
    expect(s.enabled).toBe(false);
    expect(s.intervalMinutes).toBe(1);
    expect(s.durationSeconds).toBe(600);
    expect(s.maxDexId).toBe(151);
    expect(s.balls.poke).toEqual({ cost: 0, rate: 1 });
    expect(s.balls.ultra.cost).toBeGreaterThan(0);
  });

  it('keeps the plinko multipliers an odd-length list of sane numbers', () => {
    expect(normalizeDropSettings({ multipliers: [1] }).multipliers).toHaveLength(7);
    expect(normalizeDropSettings({ multipliers: [3, -1, 3] }).multipliers).toEqual([3, 0, 3]);
    expect(normalizeDropSettings({ timezone: 'Mars/Olympus' }).timezone).toBe('UTC');
    expect(normalizeDropSettings({ timezone: 'America/Los_Angeles' }).timezone).toBe(
      'America/Los_Angeles',
    );
  });

  it('limits how many avatars are on screen and prices only known outfits', () => {
    const s = normalizeAvatarSettings({ maxOnScreen: 5000, outfitPrices: { crown: 5, nope: 1 } });
    expect(s.maxOnScreen).toBe(60);
    expect(s.outfitPrices.crown).toBe(5);
    expect(s.outfitPrices).not.toHaveProperty('nope');
    expect(s.outfitPrices.default).toBe(0);
  });
});
