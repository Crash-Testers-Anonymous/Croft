/** Per-persona global cooldown, in-memory (a restart resetting cooldowns is harmless). */
const lastFiredAt = new Map<number, number>();

export function isOnCooldown(personaId: number, cooldownMs: number): boolean {
  if (cooldownMs <= 0) return false;
  const last = lastFiredAt.get(personaId);
  return last !== undefined && Date.now() - last < cooldownMs;
}

export function markFired(personaId: number): void {
  lastFiredAt.set(personaId, Date.now());
}
