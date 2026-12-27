/** When a shoutout is asked for, and what the queue does next. No I/O, so it is unit tested. */
import type { StreamEvent } from '@streamtool/shared';

export const MAX_WAITING = 20;
/** With the overlay closed this long the stream is over; do not replay the card days later. */
export const EXPIRE_MS = 12 * 60 * 60_000;
/** One automatic card per channel in this window (a friend who raids, then chats). */
export const REPEAT_MS = 10 * 60_000;
/** Slack on top of the clip before a card nobody reported done is written off. */
export const GRACE_MS = 15_000;

export type ShoutoutReason = 'raid' | 'friend' | 'manual';

export interface ShoutoutRequest {
  platform: string;
  login: string;
  displayName: string;
  avatarUrl?: string | null;
  userId?: string;
  reason: ShoutoutReason;
}

export interface QueueRow {
  id: number;
  login: string;
  status: string;
  createdAt: Date;
  startedAt: Date | null;
  card?: Record<string, unknown> | null;
}

const clean = (name: string) => name.trim().replace(/^@/, '').toLowerCase();

/** How long a card stays up: its clip (capped, plus loading) or the clip-less duration. */
export function cardLength(
  clip: { seconds?: number } | null,
  settings: Record<string, unknown>,
): number {
  const max = Number(settings.seconds);
  if (!clip || settings.clips === false) return Number(settings.cardSeconds);
  return Math.min(Number(clip.seconds) || max, max) + 2;
}

/** The request an event makes by itself, if the streamer switched that on. */
export function requestFor(
  event: StreamEvent,
  settings: Record<string, unknown>,
  isFriend = false,
): ShoutoutRequest | null {
  const { source } = event;
  const request = (reason: ShoutoutReason): ShoutoutRequest => ({
    platform: event.platform,
    login: source.username,
    displayName: source.displayName,
    avatarUrl: source.avatarUrl,
    userId: source.userId,
    reason,
  });
  if (event.type === 'raid') return settings.raiders === true ? request('raid') : null;
  if (event.type !== 'chat.first_message') return null;
  return isFriend ? request('friend') : null;
}

export function isRepeat(rows: QueueRow[], request: ShoutoutRequest, now: number): boolean {
  const login = clean(request.login);
  return rows.some(
    (r) =>
      clean(r.login) === login &&
      (r.status !== 'done' ||
        (request.reason !== 'manual' && now - r.createdAt.getTime() < REPEAT_MS)),
  );
}

/**
 * One card at a time: which rows are over (stale or overdue) and which to start. `rows` are the
 * queued and playing ones, oldest first. Nothing starts while the overlay is not open.
 */
export function nextAction(
  rows: QueueRow[],
  now: number,
  maxSeconds: number,
  overlayOpen: boolean,
): { finish: number[]; start: number | null } {
  const finish: number[] = [];
  let busy = false;
  for (const row of rows) {
    if (row.status === 'playing') {
      const since = row.startedAt?.getTime() ?? 0;
      const seconds = Number(row.card?.seconds) || maxSeconds;
      if (now - since > seconds * 1000 + GRACE_MS) finish.push(row.id);
      else busy = true;
    } else if (!overlayOpen && now - row.createdAt.getTime() > EXPIRE_MS) {
      finish.push(row.id);
    }
  }
  const waiting = rows.find((r) => r.status === 'queued' && !finish.includes(r.id));
  return { finish, start: !busy && overlayOpen && waiting ? waiting.id : null };
}
