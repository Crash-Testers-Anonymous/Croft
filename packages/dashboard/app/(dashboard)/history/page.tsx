import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { canSeeRunHistory } from '@/lib/history-access';
import { clearQueued, saveHistorySettings } from '@/lib/run-actions';
import { RerunButton } from './RerunButton';

interface TraceEntry {
  stepType: string;
  params: unknown;
  ok: boolean;
  error?: string;
  note?: string;
  level: number;
}

interface Run {
  id: number;
  actionId: number | null;
  actionName: string;
  status: string;
  queue: string | null;
  origin: string;
  event: {
    platform?: string;
    type?: string;
    source?: { displayName?: string };
    data?: Record<string, unknown>;
  };
  steps: TraceEntry[];
  reports: { part: string; error: string }[];
  note: string | null;
  createdAt: string;
}

const STATUS_PILL: Record<string, string> = {
  ok: 'pill live',
  failed: 'pill warn',
  interrupted: 'pill warn',
};

const FILTERS = ['', 'ok', 'failed', 'queued', 'skipped', 'interrupted'];

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  // Runs can hold viewer names and messages. Checked here; each action re-checks on its own.
  const current = await getCurrentUserRole();
  if (!canSeeRunHistory(current?.role)) redirect('/');
  const { status = '' } = await searchParams;
  let runs: Run[] = [];
  let waiting: Run[] = [];
  let keepDays = 7;
  let error: string | null = null;
  try {
    [runs, waiting, { keepDays }] = await Promise.all([
      core.get<Run[]>(`/action-runs?limit=100&status=${encodeURIComponent(status)}`),
      core.get<Run[]>('/action-runs?limit=500&status=queued'),
      core.get<{ keepDays: number }>('/action-history/settings'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Run History</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          What ran, with which values. Passwords, tokens and keys are removed before anything is
          stored. Viewer names, messages and step values are kept only for events the Settings
          page's chat or event logging covers. Checks that run on every chat line (auto-moderation,
          link guard) only show up when they fail. Run again uses this stored copy, not the original
          event, and is refused when something was left out of it.
        </p>
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Keep time</h2>
            <span className="meta">older runs are deleted; 0 keeps no history</span>
          </div>
          <ActionForm
            action={saveHistorySettings}
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
          >
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="keepDays">Days</label>
              <input
                key={keepDays}
                id="keepDays"
                name="keepDays"
                type="number"
                min={0}
                max={365}
                defaultValue={keepDays}
              />
            </div>
            <button type="submit" className="btn">
              Save
            </button>
          </ActionForm>
        </div>

        {waiting.length > 0 ? (
          <div className="section">
            <div className="section-head">
              <h2>Waiting in a queue</h2>
              <span className="meta">{waiting.length} waiting</span>
            </div>
            <ActionForm action={clearQueued}>
              <button type="submit" className="btn danger">
                Drop everything waiting
              </button>
            </ActionForm>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Latest runs</h2>
            <span className="meta" style={{ display: 'flex', gap: 10 }}>
              {FILTERS.map((f) => (
                <Link
                  key={f || 'all'}
                  href={f ? `/history?status=${f}` : '/history'}
                  className="link-btn"
                  style={{ textDecoration: f === status ? 'underline' : 'none' }}
                >
                  {f || 'all'}
                </Link>
              ))}
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>when</th>
                  <th>action</th>
                  <th>by</th>
                  <th>result</th>
                  <th>details</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td className="mono">
                      <LocalTime value={run.createdAt} />
                    </td>
                    <td>
                      {run.actionId ? (
                        <Link href={`/actions/${run.actionId}`} style={{ fontWeight: 650 }}>
                          {run.actionName}
                        </Link>
                      ) : (
                        run.actionName
                      )}
                      {run.queue ? <div className="hint">queue {run.queue}</div> : null}
                    </td>
                    <td>
                      {run.event.source?.displayName ?? '—'}
                      <div className="hint">
                        {run.origin} · {run.event.platform}
                      </div>
                    </td>
                    <td>
                      <span className={STATUS_PILL[run.status] ?? 'pill off'}>
                        {run.status === 'ok' && run.reports.length > 0 ? 'ok, but' : run.status}
                      </span>
                      {run.reports.map((r) => (
                        <div className="hint" key={`${r.part}:${r.error}`}>
                          {r.part}: {r.error}
                        </div>
                      ))}
                      {run.note ? <div className="hint">{run.note}</div> : null}
                    </td>
                    <td style={{ maxWidth: 420 }}>
                      <details>
                        <summary>{run.steps.length} step(s)</summary>
                        <pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>
                          {run.event.type} {JSON.stringify(run.event.data ?? {}, null, 1)}
                        </pre>
                        {run.steps.map((s, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: a finished, fixed list
                          <div key={i} style={{ marginLeft: s.level * 14 }}>
                            <span className="mono">
                              {s.ok ? '✓' : '✗'} {s.stepType}
                            </span>
                            {s.note ? <div className="hint">{s.note}</div> : null}
                            {s.error ? <div className="hint">{s.error}</div> : null}
                            <pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>
                              {JSON.stringify(s.params)}
                            </pre>
                          </div>
                        ))}
                      </details>
                    </td>
                    <td>
                      {run.actionId && run.status !== 'queued' && run.status !== 'running' ? (
                        <RerunButton runId={run.id} />
                      ) : null}
                    </td>
                  </tr>
                ))}
                {runs.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      Nothing has run yet.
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
