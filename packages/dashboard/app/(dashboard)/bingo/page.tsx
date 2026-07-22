import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { addBingoPhrase, deleteBingoPhrase } from '@/lib/bingo-actions';
import { db } from '@/lib/db';

interface BingoBoardRow {
  squares: Array<{ text: string; marked: boolean } | null>;
}

export default async function BingoPage() {
  let phrases: (typeof schema.bingoPhrases.$inferSelect)[] = [];
  let board: BingoBoardRow | null = null;
  let error: string | null = null;

  try {
    [phrases, [board]] = await Promise.all([
      db().select().from(schema.bingoPhrases),
      db().select().from(schema.bingoBoard).limit(1),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  const SQUARES_NEEDED = 24; // 5x5 minus the free center

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Bingo</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Author a pool of possible board squares here — a shared 5×5 board (with a free center
          square) draws {SQUARES_NEEDED} of them at random each new game. Start a fresh board with{' '}
          <code>!bingonew</code> (mod-only), mark a square with <code>!bingo &lt;n&gt;</code>{' '}
          (mod-only) — the first completed row, column, or diagonal wins. Needs at least{' '}
          {SQUARES_NEEDED} phrases in the pool before a board can be drawn.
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
            <h2>Add a phrase</h2>
          </div>
          <ActionForm action={addBingoPhrase} className="form-card">
            <div className="field">
              <label htmlFor="text">Phrase</label>
              <input id="text" name="text" required placeholder="chat spams an emote" />
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Phrase pool</h2>
            <span className="meta">
              {phrases.length} / {SQUARES_NEEDED} needed to draw a board
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>phrase</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {phrases.map((p) => (
                  <tr key={p.id}>
                    <td>{p.text}</td>
                    <td>
                      <ActionForm action={deleteBingoPhrase.bind(null, p.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {phrases.length === 0 && !error ? (
                  <tr>
                    <td colSpan={2} className="empty-note">
                      No phrases yet — add some above.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Current board</h2>
          </div>
          {board ? (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, 1fr)',
                gap: 6,
                maxWidth: 500,
              }}
            >
              {board.squares.map((square, i) => (
                <div
                  key={square ? `${i}-${square.text}` : `${i}-free`}
                  className="callout"
                  style={{
                    padding: 8,
                    fontSize: 12,
                    textAlign: 'center',
                    minHeight: 60,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background:
                      square === null || square.marked ? 'var(--accent-muted)' : undefined,
                  }}
                >
                  {square === null ? 'FREE' : square.text}
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">No active board — start one in chat with !bingonew.</p>
          )}
        </div>
      </div>
    </>
  );
}
