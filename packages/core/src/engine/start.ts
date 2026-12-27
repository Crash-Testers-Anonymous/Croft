/** Wires run history and queues into a running core. */
import { ACTION_RUN_REPORTS_CHANNEL, createLogger, type RunReport } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { type ExecutorDeps, runQueued } from '../executor.js';
import { RunStore } from './runs.js';

const log = createLogger('core').child({ module: 'runs' });
const PRUNE_MS = 60 * 60_000;

export async function startRunEngine(deps: ExecutorDeps, subscriber: Redis): Promise<() => void> {
  const runs = new RunStore(deps.db);
  deps.runs = runs;
  await runs.recover();

  subscriber.subscribe(ACTION_RUN_REPORTS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to run reports', { error: err });
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== ACTION_RUN_REPORTS_CHANNEL) return;
    void (async () => {
      const report = JSON.parse(message) as RunReport;
      await runs.report(Number(report.runId), String(report.part), String(report.error));
    })().catch((err) => log.error('failed to record a run report', { error: err }));
  });

  const prune = () =>
    void runs.prune().catch((err) => log.error('run history clean-up failed', { error: err }));
  prune();
  const pruneTimer = setInterval(prune, PRUNE_MS);
  runs.startQueueWorker((row) => runQueued(row, deps));

  return () => {
    clearInterval(pruneTimer);
    runs.stop();
  };
}
