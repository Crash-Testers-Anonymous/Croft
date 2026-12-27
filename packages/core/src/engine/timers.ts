/** Which due timers may fire now, given their "only when live" and "chat lines" gates. */

/** Smallest gap between two gated timers, so waiting timers never fire as a burst. */
export const GATED_TIMER_SPACING_MS = 60_000;

export interface TimerCandidate {
  actionId: number;
  intervalMs: number;
  lastRunAt: Date | null;
}

export interface TimerGate {
  onlyWhenLive: boolean;
  minChatLines: number;
  chatLines: number;
}

export function isGated(gate: TimerGate | undefined): boolean {
  return !!gate && (gate.onlyWhenLive || gate.minChatLines > 0);
}

/**
 * `due` are timers whose interval has passed. Ungated ones always fire (unchanged behaviour).
 * Of the gated ones at most one fires per tick, the longest waiting first, and only
 * GATED_TIMER_SPACING_MS after the previous gated one. An only-when-live timer counts its interval
 * from going live, so starting a stream does not post everything at once.
 */
export function selectTimers<T extends TimerCandidate>(
  due: T[],
  gates: Map<number, TimerGate>,
  liveSince: Date | null,
  lastGatedRunAt: Date | null,
  now: number,
): T[] {
  const free = due.filter((t) => !isGated(gates.get(t.actionId)));
  if (lastGatedRunAt && now - lastGatedRunAt.getTime() < GATED_TIMER_SPACING_MS) return free;

  const ready = due.filter((t) => {
    const gate = gates.get(t.actionId);
    if (!gate || !isGated(gate)) return false;
    if (gate.chatLines < gate.minChatLines) return false;
    if (!gate.onlyWhenLive) return true;
    if (!liveSince) return false;
    const since = Math.max(t.lastRunAt?.getTime() ?? 0, liveSince.getTime());
    return now - since >= t.intervalMs;
  });
  ready.sort((a, b) => (a.lastRunAt?.getTime() ?? 0) - (b.lastRunAt?.getTime() ?? 0));
  return ready.length > 0 ? [...free, ready[0]] : free;
}
