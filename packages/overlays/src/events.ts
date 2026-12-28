/** What the overlays service does with one event, in parts that fail and retry by themselves
 * (docs/redis-streams-migration.md section 4). */
import type { Database } from '@streamtool/db';
import {
  type EventParts,
  intEnv,
  isSupport,
  type StreamEvent,
  supportKey,
} from '@streamtool/shared';
import { shoutoutFromEvent } from './shoutout.js';
import {
  addUnitsOnce,
  currentPeriodKey,
  extractUnits,
  FINANCIAL_EVENT_TYPES,
  getTipCupConfig,
} from './tip-cup.js';
import { broadcastStreamEvent, pushToOverlay } from './ws-server.js';

const SHOUTOUT_MAX_AGE_MS = intEnv('OVERLAYS_SHOUTOUT_MAX_AGE_MS', 60_000);
const SUPPORT_MAX_AGE_MS = intEnv('CORE_SUPPORT_MAX_AGE_MS', 600_000);

async function fillTipCup(db: Database, event: StreamEvent): Promise<void> {
  const config = await getTipCupConfig(db);
  const units = extractUnits(event, config.conversionRates);
  if (units === null || units === 0) return;
  const periodKey = currentPeriodKey(config.resetPeriod, config.timezone);
  const total = await addUnitsOnce(db, supportKey(event), periodKey, units);
  if (total === null) return;
  pushToOverlay('tip-cup', 'tip-cup.update', {
    total,
    goal: config.goalUnits,
    unitLabel: config.unitLabel,
  });
}

export async function handleEvent(
  db: Database,
  event: StreamEvent,
  parts: EventParts,
): Promise<void> {
  // An alert that was on screen is never shown again.
  void parts.once('broadcast', async (begin) => {
    begin();
    broadcastStreamEvent(event);
  });
  // One card per channel in ten minutes, so a second try adds none.
  void parts.safe('shoutout', () => shoutoutFromEvent(db, event), {
    maxAgeMs: isSupport(event) ? SUPPORT_MAX_AGE_MS : SHOUTOUT_MAX_AGE_MS, // a raid
  });
  // skip the config lookup (and its DB round trip on a cache miss) entirely for the vast
  // majority of events — only cheer/subscribe/superchat/gift/donation ever move the total
  if (FINANCIAL_EVENT_TYPES.has(event.type)) {
    void parts.safe('tip-cup', () => fillTipCup(db, event));
  }
}
