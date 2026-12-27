/** Fishing: pay for bait, the server decides the catch, the catch pays out in points. */
import type { StreamEvent } from '@streamtool/shared';
import {
  claimEvent,
  clock,
  creditPoints,
  type GameDeps,
  getSettings,
  pickWeighted,
  recordPlay,
  refuse,
  rollBetween,
  screenName,
  spendPoints,
  viewerFrom,
  withinLimits,
} from './common.js';
import { pushPlay } from './plays.js';

/** `value` is a multiple of the bait cost; the table returns about 95% over time. */
export const CATCHES = [
  { id: 'boot', label: 'an old boot', weight: 200, value: 0, grams: [300, 900] },
  { id: 'weed', label: 'a clump of weed', weight: 100, value: 0, grams: [50, 400] },
  { id: 'minnow', label: 'a minnow', weight: 250, value: 0.4, grams: [5, 30] },
  { id: 'perch', label: 'a perch', weight: 200, value: 0.8, grams: [200, 900] },
  { id: 'trout', label: 'a trout', weight: 130, value: 1.5, grams: [400, 2500] },
  { id: 'salmon', label: 'a salmon', weight: 70, value: 2.5, grams: [2000, 9000] },
  { id: 'pike', label: 'a pike', weight: 30, value: 4, grams: [3000, 14000] },
  { id: 'koi', label: 'a golden koi', weight: 15, value: 8, grams: [1000, 6000] },
  { id: 'chest', label: 'a treasure chest', weight: 5, value: 15, grams: [8000, 20000] },
];
/** Rounded down, so that a small bait cannot make casting pay more than the table says. */
export const catchPoints = (cost: number, value: number): number => Math.floor(cost * value);

export async function castLine(deps: GameDeps, event: StreamEvent): Promise<void> {
  const viewer = viewerFrom(event);
  if (!viewer) return;
  const settings = await getSettings(deps.db, 'fishing');
  if (!settings.enabled) return;
  const { cost } = settings.values;
  const name = await screenName(deps.db, viewer);
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    if (!(await claimEvent(tx, 'fishing', event))) return null;
    if (!(await withinLimits(tx, 'fishing', viewer, settings, now))) return null;
    if (!(await spendPoints(tx, viewer, cost, 'fishing-bait'))) return { broke: true };
    await recordPlay(tx, 'fishing', viewer, now);
    const fish = CATCHES[pickWeighted(deps, CATCHES)];
    const points = catchPoints(cost, fish.value);
    await creditPoints(tx, viewer, points, 'fishing-catch');
    return { fish, points, grams: rollBetween(deps, fish.grams[0], fish.grams[1]) };
  });

  if (!result) return;
  if (!result.fish) {
    await refuse(deps, event, `${viewer.username}, bait costs ${cost} points.`);
    return;
  }
  await pushPlay(
    deps,
    'fishing',
    {
      name,
      fish: result.fish.id,
      label: result.fish.label,
      grams: result.grams,
      points: result.points,
      cost,
    },
    event,
    `${name} caught ${result.fish.label} (${result.points} points)`,
  );
}
