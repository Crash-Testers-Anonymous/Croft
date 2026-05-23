/**
 * Mood modifiers temporarily shift a persona's behavior after an event (e.g.
 * raid → hype mode for N minutes). State is in-memory and per-process — a
 * restart resets moods, which is an acceptable tradeoff for a short-lived
 * "vibe" rather than a durable setting.
 */
import type { MoodModifiers } from './types.js';

interface ActiveMood {
  eventType: string;
  expiresAt: number;
  systemPromptAppend?: string;
  modelOverride?: string;
}

const activeMoods = new Map<number, ActiveMood>();

/** Called when an inbound StreamEvent matches one of a persona's configured mood modifiers. */
export function activateMood(
  personaId: number,
  eventType: string,
  moodModifiers: MoodModifiers | null | undefined,
): void {
  const config = moodModifiers?.[eventType];
  if (!config) return;
  activeMoods.set(personaId, {
    eventType,
    expiresAt: Date.now() + config.durationMs,
    systemPromptAppend: config.systemPromptAppend,
    modelOverride: config.modelOverride,
  });
}

function getActive(personaId: number): ActiveMood | undefined {
  const mood = activeMoods.get(personaId);
  if (!mood) return undefined;
  if (mood.expiresAt <= Date.now()) {
    activeMoods.delete(personaId);
    return undefined;
  }
  return mood;
}

export function getMoodPromptAppend(personaId: number): string | undefined {
  return getActive(personaId)?.systemPromptAppend;
}

export function getMoodModelOverride(personaId: number): string | undefined {
  return getActive(personaId)?.modelOverride;
}
