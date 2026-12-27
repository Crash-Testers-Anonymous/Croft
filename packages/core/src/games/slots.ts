/** Three-reel slots. Reels and payout are decided here, in one transaction with the bet. */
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
  screenName,
  spendPoints,
  viewerFrom,
  withinLimits,
} from './common.js';
import { pushPlay } from './plays.js';

/** Pays back about 90% over time; the test works the figure out from this table. */
export const REEL = [
  { symbol: 'lemon', weight: 30, triple: 7 },
  { symbol: 'cherry', weight: 25, triple: 10 },
  { symbol: 'bell', weight: 18, triple: 20 },
  { symbol: 'star', weight: 14, triple: 35 },
  { symbol: 'gem', weight: 9, triple: 70 },
  { symbol: 'seven', weight: 4, triple: 200 },
];
const TWO_CHERRIES = 2;

export function multiplier(reels: string[]): number {
  if (reels[0] === reels[1] && reels[1] === reels[2]) {
    return REEL.find((r) => r.symbol === reels[0])?.triple ?? 0;
  }
  return reels.filter((s) => s === 'cherry').length === 2 ? TWO_CHERRIES : 0;
}

export async function playSlots(
  deps: GameDeps,
  event: StreamEvent,
  rawBet: string | undefined,
): Promise<void> {
  const viewer = viewerFrom(event);
  if (!viewer) return;
  const settings = await getSettings(deps.db, 'slots');
  if (!settings.enabled) return;
  const { minBet, maxBet } = settings.values;
  const bet = Number(rawBet);
  const reply = (message: string) => refuse(deps, event, `${viewer.username}, ${message}`);
  if (!Number.isInteger(bet) || bet < minBet || bet > maxBet) {
    await reply(`use !slots <${minBet}-${maxBet}>.`);
    return;
  }
  const name = await screenName(deps.db, viewer);
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    if (!(await claimEvent(tx, 'slots', event))) return null;
    if (!(await withinLimits(tx, 'slots', viewer, settings, now))) return null;
    if (!(await spendPoints(tx, viewer, bet, 'slots-bet'))) return { broke: true };
    await recordPlay(tx, 'slots', viewer, now);
    const reels = [0, 1, 2].map(() => REEL[pickWeighted(deps, REEL)].symbol);
    const win = bet * multiplier(reels);
    await creditPoints(tx, viewer, win, 'slots-win');
    return { reels, win };
  });

  if (!result) return;
  if (!result.reels) {
    await reply(`you don't have ${bet} points.`);
    return;
  }
  await pushPlay(
    deps,
    'slots',
    { name, bet, reels: result.reels, win: result.win },
    event,
    `${name}: ${result.reels.join(' ')}, ${result.win ? `wins ${result.win}` : `loses ${bet}`}`,
  );
}
