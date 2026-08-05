import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMood, getMoodModelOverride, getMoodPromptAppend } from './mood.js';
import type { MoodModifiers } from './types.js';

describe('mood modifiers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const modifiers: MoodModifiers = {
    raid: { durationMs: 60_000, systemPromptAppend: 'Be extra hype!', modelOverride: 'hype-model' },
    subscribe: { durationMs: 30_000 },
  };

  it('has no active mood before activation', () => {
    expect(getMoodPromptAppend(1)).toBeUndefined();
    expect(getMoodModelOverride(1)).toBeUndefined();
  });

  it('activates a mood for a matching event type and exposes its append/model override', () => {
    activateMood(1, 'raid', modifiers);
    expect(getMoodPromptAppend(1)).toBe('Be extra hype!');
    expect(getMoodModelOverride(1)).toBe('hype-model');
  });

  it('no-ops for an event type with no configured mood modifier', () => {
    activateMood(2, 'follow', modifiers);
    expect(getMoodPromptAppend(2)).toBeUndefined();
    expect(getMoodModelOverride(2)).toBeUndefined();
  });

  it('no-ops when moodModifiers itself is null/undefined', () => {
    activateMood(3, 'raid', null);
    expect(getMoodPromptAppend(3)).toBeUndefined();
    activateMood(3, 'raid', undefined);
    expect(getMoodPromptAppend(3)).toBeUndefined();
  });

  it('expires the mood after durationMs elapses', () => {
    activateMood(4, 'subscribe', modifiers);
    expect(getMoodPromptAppend(4)).toBeUndefined(); // subscribe config has no systemPromptAppend
    vi.advanceTimersByTime(29_000);
    expect(getMoodModelOverride(4)).toBeUndefined(); // subscribe config has no modelOverride either

    activateMood(5, 'raid', modifiers);
    vi.advanceTimersByTime(59_999);
    expect(getMoodPromptAppend(5)).toBe('Be extra hype!');
    vi.advanceTimersByTime(2);
    expect(getMoodPromptAppend(5)).toBeUndefined();
    expect(getMoodModelOverride(5)).toBeUndefined();
  });

  it('re-activating the same persona for a new event replaces the previous mood', () => {
    activateMood(6, 'raid', modifiers);
    expect(getMoodPromptAppend(6)).toBe('Be extra hype!');
    activateMood(6, 'subscribe', modifiers);
    expect(getMoodPromptAppend(6)).toBeUndefined();
  });

  it('tracks moods independently per persona id', () => {
    activateMood(7, 'raid', modifiers);
    expect(getMoodPromptAppend(8)).toBeUndefined();
    expect(getMoodPromptAppend(7)).toBe('Be extra hype!');
  });
});
