/**
 * Backs the !alerts mod command (packages/core/src/plugins/builtin.ts's alerts.toggle step,
 * which writes the global 'alerts_enabled' variable). broadcastStreamEvent (ws-server.ts) is a
 * hot synchronous path called per-event, so it can't afford a DB round trip per call — this polls
 * the variable on an interval instead and exposes the last-known value synchronously, same
 * trade-off as commands.ts's mod-status cache in packages/twitch.
 */

import type { Database } from '@streamtool/db';
import { variables } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';

const log = createLogger('overlays');
const REFRESH_INTERVAL_MS = 5_000;

let alertsEnabled = true;

export function isAlertsEnabled(): boolean {
  return alertsEnabled;
}

/** For the panic button, which cannot wait for the next poll. */
export function setAlertsEnabled(enabled: boolean): void {
  alertsEnabled = enabled;
}

export function startAlertsGatePolling(db: Database): NodeJS.Timeout {
  const refresh = async () => {
    try {
      const [row] = await db
        .select()
        .from(variables)
        .where(
          and(
            eq(variables.scope, 'global'),
            eq(variables.key, 'alerts_enabled'),
            isNull(variables.userId),
          ),
        )
        .orderBy(desc(variables.updatedAt))
        .limit(1);
      // Unset (never toggled) defaults to enabled — only an explicit `false` mutes alert-box.
      alertsEnabled = row?.value !== false;
    } catch (err) {
      log.error('alerts-gate: failed to refresh alerts_enabled — keeping last known value', {
        error: err,
      });
    }
  };
  void refresh();
  return setInterval(refresh, REFRESH_INTERVAL_MS);
}
