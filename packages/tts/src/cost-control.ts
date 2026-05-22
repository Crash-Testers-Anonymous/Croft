/**
 * In-process spend guard for billed cloud engines (ElevenLabs/Azure/Google
 * bill per character). A daily character budget and a per-user cooldown —
 * both reset on container restart, which is an acceptable MVP tradeoff:
 * the failure mode is "budget resets a bit early", not "silent overspend".
 */
import type { CostControlSettings } from './repo.js';

function nextUtcMidnight(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
}

let dailyCharsUsed = 0;
let dailyResetAt = nextUtcMidnight();
const lastCloudSpeakAt = new Map<string, number>();

function rollDailyWindow(): void {
  if (Date.now() >= dailyResetAt) {
    dailyCharsUsed = 0;
    dailyResetAt = nextUtcMidnight();
  }
}

/** Reserves `chars` against today's cloud budget. Returns false (and reserves nothing) if it would exceed the cap. */
export function reserveCloudCharacterBudget(settings: CostControlSettings, chars: number): boolean {
  rollDailyWindow();
  if (settings.dailyCloudCharacterBudget <= 0) return true;
  if (dailyCharsUsed + chars > settings.dailyCloudCharacterBudget) return false;
  dailyCharsUsed += chars;
  return true;
}

/** True if platform+userId is past its cloud-engine cooldown — also marks them as having just spoken. */
export function checkAndMarkCloudCooldown(
  settings: CostControlSettings,
  platform: string,
  userId: string,
): boolean {
  if (settings.perUserCloudCooldownMs <= 0) return true;
  const key = `${platform}:${userId}`;
  const last = lastCloudSpeakAt.get(key) ?? 0;
  const now = Date.now();
  if (now - last < settings.perUserCloudCooldownMs) return false;
  lastCloudSpeakAt.set(key, now);
  return true;
}
