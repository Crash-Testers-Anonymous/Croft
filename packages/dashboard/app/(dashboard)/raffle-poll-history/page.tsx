import { core } from '@/lib/core';

interface RaffleEntry {
  id: number;
  platform: string;
  userId: string;
  username: string;
  displayName: string | null;
  weight: number;
  createdAt: string;
}

interface Raffle {
  id: number;
  name: string;
  status: 'open' | 'closed' | 'cancelled';
  winnerCount: number;
  subMultiplier: number;
  entryCost: number | null;
  durationSeconds: number | null;
  endsAt: string | null;
  startedAt: string;
  endedAt: string | null;
  winnerMessage: string | null;
  createdAt: string;
  entries?: RaffleEntry[];
  winners?: RaffleEntry[];
}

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
  status: 'open' | 'closed' | 'cancelled';
  options: string[];
  allowMultiple: boolean;
  subMultiplier: number;
  durationSeconds: number | null;
  endsAt: string | null;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  votes?: PollVote[];
  totals?: number[];
}

export default async function RafflePollHistoryPage() {
  let raffles: Raffle[] = [];
  let polls: Poll[] = [];
  let error: string | null = null;

  try {
    [raffles, polls] = await Promise.all([
      core.get<Raffle[]>('/raffles/history'),
      core.get<Poll[]>('/polls/history'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  const closedRaffles = raffles.filter((r) => r.status !== 'open');
  const closedPolls = polls.filter((p) => p.status !== 'open');

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Raffle / Poll History</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">Past raffles and polls, including winners and vote totals.</p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>core unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Raffles</h2>
            <span className="meta">{closedRaffles.length} past</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>status</th>
                  <th>entries</th>
                  <th>winners</th>
                  <th>ended</th>
                </tr>
              </thead>
              <tbody>
                {closedRaffles.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.name}</b>
                      {r.entryCost !== null ? (
                        <div className="card-kind">cost: {r.entryCost} pts</div>
                      ) : null}
                    </td>
                    <td>
                      <span className={`pill ${r.status === 'closed' ? 'live' : 'off'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="num mono">{r.entries?.length ?? '—'}</td>
                    <td className="mono">
                      {r.status === 'cancelled'
                        ? '—'
                        : r.winners && r.winners.length > 0
                          ? r.winners.map((w) => w.displayName ?? w.username).join(', ')
                          : 'no entries'}
                    </td>
                    <td className="mono">
                      {r.endedAt ? new Date(r.endedAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
                {closedRaffles.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      No past raffles yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Polls</h2>
            <span className="meta">{closedPolls.length} past</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>question</th>
                  <th>status</th>
                  <th>options</th>
                  <th>winner</th>
                  <th>ended</th>
                </tr>
              </thead>
              <tbody>
                {closedPolls.map((p) => {
                  const totals = p.totals ?? [];
                  const max = totals.length > 0 ? Math.max(...totals) : 0;
                  const winnerIndex = max > 0 ? totals.indexOf(max) : -1;
                  return (
                    <tr key={p.id}>
                      <td>
                        <b>{p.question}</b>
                      </td>
                      <td>
                        <span className={`pill ${p.status === 'closed' ? 'live' : 'off'}`}>
                          {p.status}
                        </span>
                      </td>
                      <td className="mono">{p.options.length}</td>
                      <td className="mono">
                        {p.status === 'cancelled'
                          ? '—'
                          : winnerIndex >= 0
                            ? `${winnerIndex + 1}. ${p.options[winnerIndex]}`
                            : 'no votes'}
                      </td>
                      <td className="mono">
                        {p.endedAt ? new Date(p.endedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  );
                })}
                {closedPolls.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      No past polls yet.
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
