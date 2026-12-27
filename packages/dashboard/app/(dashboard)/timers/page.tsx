import { schema } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';
import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { toggleScheduledTrigger } from '@/lib/actions-shared';
import { db } from '@/lib/db';
import { createRotatingTimer, saveTimerRule } from '@/lib/run-actions';

interface TimerRow {
  actionId: number;
  actionName: string;
  scheduledId: number;
  intervalMs: number | null;
  cronExpr: string | null;
  lastRunAt: Date | null;
  enabled: boolean;
  onlyWhenLive: boolean | null;
  minChatLines: number | null;
}

/** "every 5m", "every 1h 30m", etc. — coarse, human-friendly, not a full duration formatter;
 * this only ever renders scheduledTriggers.intervalMs, which streamers set in round units. */
function formatInterval(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 && parts.length === 0) parts.push(`${seconds}s`);

  return `every ${parts.length > 0 ? parts.join(' ') : `${totalSeconds}s`}`;
}

function formatLastRun(lastRunAt: Date | null): string {
  if (!lastRunAt) return 'never';
  const elapsedMs = Date.now() - lastRunAt.getTime();
  if (elapsedMs < 60_000) return 'just now';
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

async function loadTimers(): Promise<TimerRow[]> {
  const rows = await db()
    .select({
      actionId: schema.actions.id,
      actionName: schema.actions.name,
      scheduledId: schema.scheduledTriggers.id,
      intervalMs: schema.scheduledTriggers.intervalMs,
      cronExpr: schema.scheduledTriggers.cronExpr,
      lastRunAt: schema.scheduledTriggers.lastRunAt,
      enabled: schema.scheduledTriggers.enabled,
      onlyWhenLive: schema.timerRules.onlyWhenLive,
      minChatLines: schema.timerRules.minChatLines,
    })
    .from(schema.triggers)
    .innerJoin(schema.actions, eq(schema.actions.id, schema.triggers.actionId))
    .innerJoin(schema.scheduledTriggers, eq(schema.scheduledTriggers.actionId, schema.actions.id))
    .leftJoin(schema.timerRules, eq(schema.timerRules.actionId, schema.actions.id))
    .where(and(eq(schema.triggers.triggerType, 'timer')));

  return rows;
}

export default async function TimersPage() {
  let timers: TimerRow[] = [];
  let error: string | null = null;
  try {
    timers = await loadTimers();
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Timers</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          A management view over every action whose trigger is a schedule — no separate timer
          system, just every existing <code>triggerType: &apos;timer&apos;</code> action in one
          table instead of buried one at a time. Head to the{' '}
          <Link href="/actions">Actions page</Link> to create a new timer or edit its full
          configuration (interval, cron, steps).
        </p>

        {error ? (
          <div className="callout danger">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <div>
              <b>{error}</b> Could not load timers.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>New rotating message</h2>
            <span className="meta">posts the next message of a list each time</span>
          </div>
          <ActionForm action={createRotatingTimer} className="form-card">
            <div className="field-row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="name">Name</label>
                <input id="name" name="name" placeholder="Promos" required />
              </div>
              <div className="field">
                <label htmlFor="minutes">Every (minutes)</label>
                <input id="minutes" name="minutes" type="number" min={1} defaultValue={15} />
              </div>
              <div className="field">
                <label htmlFor="minChatLines">After this many chat lines</label>
                <input
                  id="minChatLines"
                  name="minChatLines"
                  type="number"
                  min={0}
                  defaultValue={10}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="messages">Messages, one per line</label>
              <textarea id="messages" name="messages" rows={4} required />
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
              <input
                type="checkbox"
                className="checkbox-toggle"
                name="onlyWhenLive"
                defaultChecked
              />
              only while live
            </label>
            <div className="hint" style={{ marginBottom: 12 }}>
              Posts to Twitch, YouTube and Kick; TikTok cannot be posted to. &quot;Live&quot; is
              known from Twitch, YouTube, TikTok and, with its webhooks set up, Kick. Waiting timers
              post one at a time, at least a minute apart.
            </div>
            <button type="submit" className="btn primary">
              Create timer
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>All timers</h2>
            <span className="meta">{timers.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>action</th>
                  <th>schedule</th>
                  <th>waits for</th>
                  <th>last run</th>
                  <th>enabled</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {timers.map((t) => (
                  <tr key={t.scheduledId}>
                    <td>
                      <Link href={`/actions/${t.actionId}`} style={{ fontWeight: 650 }}>
                        {t.actionName}
                      </Link>
                    </td>
                    <td className="mono">
                      {t.intervalMs != null ? formatInterval(t.intervalMs) : (t.cronExpr ?? '—')}
                    </td>
                    <td>
                      <ActionForm
                        action={saveTimerRule.bind(null, t.actionId)}
                        style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
                      >
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            className="checkbox-toggle"
                            name="onlyWhenLive"
                            defaultChecked={t.onlyWhenLive ?? false}
                          />
                          live
                        </label>
                        <input
                          name="minChatLines"
                          type="number"
                          min={0}
                          defaultValue={t.minChatLines ?? 0}
                          aria-label={`Chat lines ${t.actionName} waits for`}
                          style={{ width: 70 }}
                        />
                        chat lines
                        <button type="submit" className="link-btn">
                          Save
                        </button>
                      </ActionForm>
                    </td>
                    <td className="mono">{formatLastRun(t.lastRunAt)}</td>
                    <td>
                      <Toggle
                        id={t.scheduledId}
                        defaultOn={t.enabled}
                        action={toggleScheduledTrigger}
                        label={`Toggle timer for ${t.actionName}`}
                      />
                    </td>
                    <td>
                      <Link href={`/actions/${t.actionId}`} className="link-btn">
                        Configure →
                      </Link>
                    </td>
                  </tr>
                ))}
                {timers.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No timers configured — create one from the Actions page by setting a trigger
                      type of &apos;timer&apos;.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
