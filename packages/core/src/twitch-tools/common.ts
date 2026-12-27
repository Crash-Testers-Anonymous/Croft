/** Small helpers shared by the four Twitch tools. */
import type { Platform } from '@streamtool/shared';

/** Platforms whose connector can post a chat message. TikTok cannot. */
export const CHAT_PLATFORMS = ['twitch', 'youtube', 'kick'] as const;
export const CHAT_MAX_LENGTH = 450;

export type Say = (message: string, platforms?: readonly Platform[]) => Promise<void>;

/** Runs one caller at a time. core is single-replica by design, so this is enough. */
export function createLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

/** `{name}` placeholders in a streamer's message. Unknown ones are left as typed. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template
    .replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all))
    .slice(0, CHAT_MAX_LENGTH);
}

/** An error the streamer should read, as opposed to a bug. Routes answer 400 with the message. */
export class ToolError extends Error {}
