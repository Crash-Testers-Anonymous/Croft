import { ActionForm } from '@/components/ActionForm';
import { core } from '@/lib/core';
import { adjustBalance } from '@/lib/loyalty-actions';

interface LeaderboardRow {
  id: number;
  platform: string;
  userId: string;
  username: string;
  balance: number;
}

export default async function LoyaltyPage() {
  let leaderboard: LeaderboardRow[] = [];
  let error: string | null = null;
  try {
    leaderboard = await core.get<LeaderboardRow[]>('/loyalty/leaderboard?limit=25');
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Loyalty</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          A platform-agnostic points ledger, earned by watching and spent in the Rewards Store.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="callout">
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
            Watch-time accrual currently runs at a single flat rate for every platform (1 point /
            minute, active viewers only). YouTube has no reliable per-viewer presence API, so its
            accrual is best-effort and only starts once a connector begins reporting viewer
            join/leave activity for it. Per-platform rate configuration is tracked as a follow-up.
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Adjust a balance</h2>
          </div>
          <ActionForm action={adjustBalance} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Platform">Platform</label>
                <select id="f1_Platform" name="platform" defaultValue="twitch">
                  <option value="twitch">twitch</option>
                  <option value="youtube">youtube</option>
                  <option value="tiktok">tiktok</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f2_User">User ID</label>
                <input
                  id="f2_User"
                  name="userId"
                  required
                  placeholder="platform-specific user id"
                />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f3_Username">Username (for new rows)</label>
                <input id="f3_Username" name="username" placeholder="kelp.exe" />
              </div>
              <div className="field">
                <label htmlFor="f4_Amount">Amount (+/-)</label>
                <input
                  id="f4_Amount"
                  name="delta"
                  type="number"
                  required
                  placeholder="500 or -200"
                />
              </div>
            </div>
            <button type="submit" className="btn primary">
              Apply
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Leaderboard</h2>
            <span className="meta">top 25</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>viewer</th>
                  <th>platform</th>
                  <th>balance</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((row, idx) => (
                  <tr key={row.id}>
                    <td className="mono">{idx + 1}</td>
                    <td>{row.username}</td>
                    <td className="mono">{row.platform}</td>
                    <td className="num mono">{row.balance.toLocaleString()}</td>
                  </tr>
                ))}
                {leaderboard.length === 0 && !error ? (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      No points earned yet.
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
