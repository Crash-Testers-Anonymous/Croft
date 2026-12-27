/**
 * Core records what each action ran. A step that another service carries out can fail long after
 * core sent it, so that service reports back here and the failure shows in the run history.
 */
import type { Redis } from 'ioredis';

export const ACTION_RUN_REPORTS_CHANNEL = 'streamtool:core:run-reports';

export interface RunReport {
  runId: number;
  part: string;
  error: string;
}

/** No-op for a command that did not come from a recorded run. */
export async function publishRunReport(
  publisher: Pick<Redis, 'publish'>,
  payload: Record<string, unknown>,
  part: string,
  error: string,
): Promise<void> {
  if (typeof payload._runId !== 'number') return;
  const report: RunReport = { runId: payload._runId, part, error: error.slice(0, 500) };
  await publisher.publish(ACTION_RUN_REPORTS_CHANNEL, JSON.stringify(report));
}
