/** Cron expressions of timer triggers, e.g. `0 18 * * 5`. */
import { Cron } from 'croner';

/** `CRON_TZ=America/Los_Angeles 0 18 * * 5` sets the time zone, as other schedulers write it. */
function parse(expression: string): Cron {
  const [, timezone, pattern] = expression.trim().match(/^(?:CRON_TZ=(\S+)\s+)?(.+)$/) ?? [];
  return new Cron(pattern ?? '', { timezone: timezone ?? 'UTC', mode: '5-part' });
}

export function isCron(expression: string): boolean {
  try {
    // Throws for a bad pattern at once, and for an unknown time zone when it is used.
    return parse(expression).nextRun() !== undefined;
  } catch {
    return false;
  }
}

/** Whether the schedule had a run after `since`, up to now. */
export function cronDue(expression: string, since: Date, now: Date): boolean {
  try {
    const next = parse(expression).nextRun(since);
    return next !== null && next <= now;
  } catch {
    return false; // saved before expressions were checked
  }
}
