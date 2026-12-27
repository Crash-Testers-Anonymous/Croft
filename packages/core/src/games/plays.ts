/**
 * Slots and fishing results. The overlay shows them one after another; when its line would grow
 * too long, later results are told in chat instead, several to a message.
 */
import { overlaySettings } from '@streamtool/db';
import { GAME_PLAY_EVENT, type StreamEvent } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { clock, type GameDeps, originOf, pushOverlay, say } from './common.js';

/** Below the overlay's own limit of 20, so that it never has to drop one. */
export const MAX_WAITING_PLAYS = 15;
const ANIMATION_SECONDS = { slots: 1.8, fishing: 2.2 };
const FLUSH_MS = 5_000;
const MESSAGE_LENGTH = 440;

interface Line {
  event: StreamEvent;
  text: string;
}

interface Waiting {
  busyUntil: Partial<Record<'slots' | 'fishing', number>>;
  lines: Line[];
  flushedAt: number;
}

const waiting = new WeakMap<Redis, Waiting>();

function stateOf(deps: GameDeps): Waiting {
  const state = waiting.get(deps.publisher) ?? { busyUntil: {}, lines: [], flushedAt: 0 };
  waiting.set(deps.publisher, state);
  return state;
}

export async function pushPlay(
  deps: GameDeps,
  game: 'slots' | 'fishing',
  data: Record<string, unknown>,
  event: StreamEvent,
  text: string,
): Promise<void> {
  const [overlay] = await deps.db
    .select({ settings: overlaySettings.settings })
    .from(overlaySettings)
    .where(eq(overlaySettings.overlay, game));
  const each = (ANIMATION_SECONDS[game] + Number(overlay?.settings.showSeconds ?? 8)) * 1000;
  const state = stateOf(deps);
  const now = clock(deps).getTime();
  const free = Math.max(now, state.busyUntil[game] ?? 0);
  if ((free - now) / each >= MAX_WAITING_PLAYS) {
    state.lines.push({ event: originOf(event), text });
    return;
  }
  state.busyUntil[game] = free + each;
  await pushOverlay(deps.publisher, game, GAME_PLAY_EVENT, data);
}

/** Sends the results that did not fit on screen; the game loop calls this. */
export async function flushPlays(deps: GameDeps): Promise<void> {
  const state = stateOf(deps);
  const now = clock(deps).getTime();
  if (state.lines.length === 0 || now - state.flushedAt < FLUSH_MS) return;
  state.flushedAt = now;
  const byPlatform = new Map<string, Line[]>();
  for (const line of state.lines.splice(0)) {
    byPlatform.set(line.event.platform, [...(byPlatform.get(line.event.platform) ?? []), line]);
  }
  for (const lines of byPlatform.values()) {
    let message = '';
    for (const line of lines) {
      if (message && message.length + line.text.length + 3 > MESSAGE_LENGTH) {
        await say(deps.publisher, lines[0].event, message);
        message = '';
      }
      message += message ? ` | ${line.text}` : line.text;
    }
    await say(deps.publisher, lines[0].event, message);
  }
}
