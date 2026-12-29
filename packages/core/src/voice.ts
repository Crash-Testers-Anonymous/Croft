/**
 * Voice triggers: what the streamer said comes in as text, and the words found in it run actions.
 * The text itself is never stored: the run history keeps nothing of a `voice.heard` event.
 */
import { randomUUID } from 'node:crypto';
import { type Database, voiceTriggers } from '@streamtool/db';
import { createLogger, findWords, type StreamEvent, type VoiceMode } from '@streamtool/shared';
import { asc, eq } from 'drizzle-orm';
import { type ExecutorDeps, runActionById } from './executor.js';

const log = createLogger('core').child({ module: 'voice' });
/** A long word list in one sentence must not start a hundred actions. */
const MAX_PER_SENTENCE = 10;

export type VoiceTrigger = typeof voiceTriggers.$inferSelect;
export interface Heard {
  triggerId: number;
  name: string;
  word: string;
}

export const listVoiceTriggers = (db: Database): Promise<VoiceTrigger[]> =>
  db.select().from(voiceTriggers).orderBy(asc(voiceTriggers.id));

/** What would run, for the test box; and the first half of the real thing. */
export async function matchVoice(db: Database, said: string): Promise<Heard[]> {
  const triggers = await db
    .select()
    .from(voiceTriggers)
    .where(eq(voiceTriggers.enabled, true))
    .orderBy(asc(voiceTriggers.id));
  return triggers
    .flatMap((t) =>
      findWords(said, { ...t, mode: t.mode as VoiceMode }).map((word) => ({
        triggerId: t.id,
        name: t.name,
        word,
      })),
    )
    .slice(0, MAX_PER_SENTENCE);
}

/** When each trigger may run again. In memory: a restart only forgets a pause. */
const pausedUntil = new Map<number, number>();

/** Runs the actions of the words in it, one after the other, and says which. */
export async function hearVoice(
  deps: ExecutorDeps,
  said: string,
  now = Date.now(),
): Promise<Heard[]> {
  const matched = await matchVoice(deps.db, said);
  if (matched.length === 0) return [];
  const triggers = new Map((await listVoiceTriggers(deps.db)).map((t) => [t.id, t]));
  const paused = new Set([...triggers.keys()].filter((id) => (pausedUntil.get(id) ?? 0) > now));
  const heard = matched.filter(({ triggerId }) => !paused.has(triggerId));
  for (const { triggerId } of heard) {
    const seconds = triggers.get(triggerId)?.cooldownSeconds ?? 0;
    if (seconds > 0) pausedUntil.set(triggerId, now + seconds * 1000);
  }
  void (async () => {
    for (const { triggerId, word } of heard) {
      const actionId = triggers.get(triggerId)?.actionId;
      if (!actionId) continue;
      const event: StreamEvent = {
        id: randomUUID(),
        timestamp: new Date(now).toISOString(),
        platform: 'internal',
        type: 'voice.heard',
        source: { userId: 'voice', username: 'voice', displayName: 'Voice' },
        data: { word, said },
      };
      await runActionById(actionId, event, deps, 0, { origin: 'event' }).catch((error) =>
        log.error('voice action failed', { triggerId, error }),
      );
    }
  })();
  return heard;
}
