import { ActionForm } from '@/components/ActionForm';
import { core } from '@/lib/core';
import { cancelPoll, closePoll, createPoll } from '@/lib/raffles-poll-actions';

interface PollVote {
  id: number;
  platform: string;
  userId: string;
  username: string;
  displayName: string | null;
  optionIndex: number;
  weight: number;
  createdAt: string;
}

interface Poll {
  id: number;
  question: string;
  status: string;
  options: string[];
  allowMultiple: boolean;
  subMultiplier: number;
  durationSeconds: number | null;
  endsAt: string | null;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
}

export default async function PollsPage() {
  let openPoll: Poll | null = null;
  let votes: PollVote[] = [];
  let error: string | null = null;

  try {
    const state = await core.get<{ poll: Poll | null; votes: PollVote[] }>('/polls/open');
    openPoll = state.poll;
    votes = state.votes;
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  const totalsByIndex = openPoll
    ? openPoll.options.map((_opt, i) =>
        votes.reduce((sum, v) => sum + (v.optionIndex === i ? v.weight : 0), 0),
      )
    : [];
  const totalVotes = totalsByIndex.reduce((a, b) => a + b, 0);
  const endsAt = openPoll?.endsAt ? new Date(openPoll.endsAt) : null;
  const now = Date.now();
  const autoCloseInSeconds =
    endsAt && endsAt.getTime() > now ? Math.max(0, Math.ceil((endsAt.getTime() - now) / 1000)) : 0;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Polls</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Run a poll viewers vote on with <code>!vote &lt;number&gt;</code>. One vote per viewer per
          poll; subscriber/member weight still applies. Close the poll to reveal totals and push the
          final result to the overlay.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>core unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        {openPoll ? (
          <div className="section">
            <div className="section-head">
              <h2>Open poll</h2>
              <span className="pill live">
                <span className="dot live" />
                {votes.length} votes
              </span>
            </div>
            <div className="form-card">
              <h3 style={{ marginTop: 0 }}>{openPoll.question}</h3>
              <div className="hint">
                sub/ member multiplier ×{openPoll.subMultiplier.toFixed(1)}
                {openPoll.durationSeconds !== null && autoCloseInSeconds > 0
                  ? ` · auto-closes in ${formatDuration(autoCloseInSeconds)}`
                  : openPoll.durationSeconds !== null
                    ? ' · auto-closing'
                    : ' · manual close only'}
              </div>

              <div className="table-wrap" style={{ marginTop: 16 }}>
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>option</th>
                      <th>weighted votes</th>
                      <th>share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openPoll.options.map((option, i) => {
                      const count = totalsByIndex[i] ?? 0;
                      const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                      return (
                        <tr key={`${openPoll.id}-${option}`}>
                          <td className="num mono">{i + 1}</td>
                          <td>{option}</td>
                          <td className="num mono">{count.toFixed(1)}</td>
                          <td style={{ width: 160 }}>
                            <div
                              style={{
                                height: 6,
                                borderRadius: 3,
                                background: 'var(--bg-tertiary)',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${pct}%`,
                                  height: '100%',
                                  background: 'var(--accent)',
                                  transition: 'width 0.3s ease',
                                }}
                              />
                            </div>
                            <span className="hint">{pct}%</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                <ActionForm action={closePoll}>
                  <button type="submit" className="btn primary">
                    Close poll &amp; reveal winner
                  </button>
                </ActionForm>
                <ActionForm action={cancelPoll}>
                  <button type="submit" className="btn secondary">
                    Cancel poll
                  </button>
                </ActionForm>
              </div>
            </div>
          </div>
        ) : (
          <div className="section">
            <div className="section-head">
              <h2>New poll</h2>
            </div>
            <ActionForm action={createPoll} className="form-card">
              <div className="field">
                <label htmlFor="f1_Question">Question</label>
                <input
                  id="f1_Question"
                  name="question"
                  required
                  placeholder="What should I play next?"
                />
              </div>
              <div className="field">
                <label htmlFor="f2_Options">Options</label>
                <textarea
                  id="f2_Options"
                  name="options"
                  rows={4}
                  required
                  placeholder="One option per line\nAt least two"
                />
                <div className="hint">
                  Enter each option on its own line. Chat types the number.
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f3_Multiplier">Sub/member multiplier</label>
                  <input
                    id="f3_Multiplier"
                    name="subMultiplier"
                    type="number"
                    min={1}
                    step={0.5}
                    defaultValue={1}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f4_Duration">Auto-close (seconds, optional)</label>
                  <input
                    id="f4_Duration"
                    name="durationSeconds"
                    type="number"
                    min={1}
                    placeholder="manual"
                  />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Start poll
              </button>
            </ActionForm>
          </div>
        )}

        <div className="section">
          <div className="section-head">
            <h2>Overlay URL</h2>
          </div>
          <p className="hint">Add this as a browser source in OBS for the live poll bar.</p>
          <code className="mono">/overlays/poll</code>
        </div>
      </div>
    </>
  );
}

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
