/**
 * The worst install for a busy chat: every action the migrations seed is switched on, and so is what
 * the ones that run on every chat line depend on.
 */
import {
  actionSteps,
  actions,
  automodRules,
  type Database,
  screenGameSettings,
  speechConfig,
  streamSessions,
  triggers,
  viewerLurkers,
  viewerWalkons,
} from '@streamtool/db';
import { expect } from 'vitest';

export type Seeds = { name: string; trigger: object; steps: object[] }[];

/** What the migrations seeded: to be read before the first reset empties the tables. */
export async function readSeeds(db: Database): Promise<Seeds> {
  const [allActions, allTriggers, allSteps] = await Promise.all([
    db.select().from(actions),
    db.select().from(triggers),
    db.select().from(actionSteps),
  ]);
  return allActions.flatMap(({ id, name }) =>
    allTriggers
      .filter((trigger) => trigger.actionId === id)
      .map((trigger) => ({ name, trigger, steps: allSteps.filter((s) => s.actionId === id) })),
  );
}

/** Of the viewers x0 to x4999 every 25th lurks, and every 250th has a walk-on. */
export async function switchEverythingOn(db: Database, seeds: Seeds): Promise<void> {
  expect(seeds.length).toBeGreaterThan(6);
  for (const { name, trigger, steps } of seeds) {
    const [{ id: actionId }] = await db.insert(actions).values({ name, enabled: true }).returning();
    await db.insert(triggers).values({ ...trigger, id: undefined, actionId } as never);
    for (const step of steps) {
      await db.insert(actionSteps).values({ ...step, id: undefined, actionId } as never);
    }
  }
  await db.insert(screenGameSettings).values({ game: 'avatars', settings: { enabled: true } });
  await db.insert(speechConfig).values({ id: 1, settings: { autoTranslate: true } });
  await db
    .insert(automodRules)
    .values({ name: 'word', ruleType: 'word', pattern: 'notsaidhere', action: 'delete' });
  await db.insert(streamSessions).values({ platform: 'twitch', lastSeenAt: new Date() });
  // Some of the viewers have something to do with it: they come back, or walk on.
  const viewer = (i: number) => ({ platform: 'twitch', userId: `x${i}` });
  const since = new Date(Date.now() - 3_600_000);
  await db
    .insert(viewerLurkers)
    .values(
      Array.from({ length: 200 }, (_, i) => ({ ...viewer(i * 25), username: `n${i}`, since })),
    );
  await db
    .insert(viewerWalkons)
    .values(Array.from({ length: 20 }, (_, i) => ({ ...viewer(i * 250), displayName: `n${i}` })));
}
