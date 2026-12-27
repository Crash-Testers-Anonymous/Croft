import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LocalTime } from '@/components/LocalTime';
import { ResultForm } from '@/components/ResultForm';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import type { GameEffectsState, GuestRow } from '@/lib/game-effects';
import {
  addGuest,
  endGuest,
  inviteGuest,
  restartGuest,
  saveGuest,
  saveTarget,
} from '@/lib/game-effects-actions';

function guestState(g: GuestRow): string {
  if (g.removing) return 'Being removed.';
  if (!g.active) return 'Saved as a regular. Nothing is read until you start a session.';
  if (g.signInError) return g.signInError;
  if (g.signedIn) return 'Signed in: chat, bits, subs and channel points count.';
  if (g.inviteOpenUntil)
    return 'Invited. Chat and bits already count; subs and channel points not yet.';
  return 'Chat and bits count. Subs and channel points only after they sign in.';
}

export default async function GuestsPage() {
  const role = (await getCurrentUserRole())?.role;
  if (role !== 'owner' && role !== 'editor') redirect('/game-effects');
  const state = await core.get<GameEffectsState>('/game-effects').catch(() => null);
  if (!state) {
    return (
      <div className="page">
        <h1>Guests</h1>
        <div className="callout danger">
          <div>
            <b>core unreachable.</b>
          </div>
        </div>
      </div>
    );
  }
  const names = new Map(state.guests.map((g) => [g.id, g.name]));
  const { publicUrl, target } = state.settings;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">
            <Link href="/game-effects">panel / game effects</Link>
          </div>
          <h1>Guests</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          When you play with another Twitch streamer, their chat can ask for effects too, with{' '}
          <code>!effect</code> in their own chat. Nothing else in Croft reacts to a guest: no
          alerts, points, goals or counters. When the session ends, everything about them is
          deleted, unless you save them as a regular.
        </p>

        <div className="section">
          <div className="section-head">
            <h2>Add a guest</h2>
          </div>
          <ResultForm action={addGuest} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="guest_login">Twitch channel</label>
                <input id="guest_login" name="login" required maxLength={200} />
              </div>
              <div className="field">
                <label htmlFor="guest_player">Their name in the game</label>
                <input id="guest_player" name="playerName" maxLength={64} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="guest_regular">Save as a regular</label>
              <input
                id="guest_regular"
                name="regular"
                type="checkbox"
                className="checkbox-toggle"
              />
            </div>
            <button type="submit" className="btn primary">
              Start session
            </button>
          </ResultForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Guests</h2>
          </div>
          <div className="grid">
            {state.guests.map((g) => (
              <div className="card" key={g.id}>
                <div className="card-top">
                  <div className="card-name">{g.name}</div>
                  <span className={`pill ${g.active ? 'live' : 'off'}`}>
                    {g.active ? 'in session' : 'not active'}
                  </span>
                </div>
                <div className="card-desc">{guestState(g)}</div>
                {g.active ? (
                  <>
                    <div className="hint">
                      since <LocalTime value={g.startedAt} time />
                    </div>
                    <ResultForm action={inviteGuest.bind(null, g.id)}>
                      <div className="field">
                        <label htmlFor={`invite${g.id}`}>Invite link works for</label>
                        <select id={`invite${g.id}`} name="hours" defaultValue="24">
                          <option value="1">1 hour</option>
                          <option value="24">24 hours</option>
                          <option value="168">7 days</option>
                        </select>
                      </div>
                      <button type="submit" className="btn" disabled={!publicUrl}>
                        {g.signedIn ? 'New invite link' : 'Make invite link'}
                      </button>
                      {publicUrl ? null : (
                        <div className="hint">
                          Guest links need a public address, see below. Without one their chat can
                          still use <code>!effect</code>.
                        </div>
                      )}
                    </ResultForm>
                  </>
                ) : null}
                <details>
                  <summary className="link-btn">Settings</summary>
                  <ResultForm action={saveGuest.bind(null, g.id)}>
                    <div className="field" style={{ marginTop: 12 }}>
                      <label htmlFor={`player${g.id}`}>Their name in the game</label>
                      <input
                        id={`player${g.id}`}
                        name="playerName"
                        maxLength={64}
                        defaultValue={g.playerName ?? ''}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`regular${g.id}`}>Regular</label>
                      <input
                        id={`regular${g.id}`}
                        name="regular"
                        type="checkbox"
                        className="checkbox-toggle"
                        defaultChecked={g.regular}
                      />
                      {g.active ? null : (
                        <div className="hint">
                          Switching this off deletes them and their sign-in.
                        </div>
                      )}
                    </div>
                    <button type="submit" className="btn primary">
                      Save
                    </button>
                  </ResultForm>
                </details>
                {g.removing ? null : (
                  <div className="card-actions">
                    <ResultForm
                      action={
                        g.active
                          ? endGuest.bind(null, g.id, false)
                          : restartGuest.bind(null, g.login)
                      }
                    >
                      <button type="submit" className="btn">
                        {g.active ? 'End session' : 'Start session'}
                      </button>
                    </ResultForm>
                    {g.regular ? (
                      <ResultForm action={endGuest.bind(null, g.id, true)}>
                        <button type="submit" className="btn danger">
                          Delete
                        </button>
                      </ResultForm>
                    ) : null}
                  </div>
                )}
              </div>
            ))}
          </div>
          {state.guests.length === 0 ? <div className="empty-note">No guests.</div> : null}
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Who gets hit</h2>
          </div>
          <ResultForm action={saveTarget} className="form-card">
            <div className="field">
              <label htmlFor="target">While a guest is in the session, effects hit</label>
              <select id="target" name="target" defaultValue={target}>
                <option value="me">me</option>
                <option value="guest">the guest</option>
                <option value="both">both of us</option>
              </select>
              <div className="hint">
                Which effects guest chats may use is set per effect on the{' '}
                <Link href="/game-effects">Game Effects page</Link>.
              </div>
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ResultForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>This stream, per chat</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>chat</th>
                  <th>effects</th>
                  <th>points</th>
                  <th>channel points</th>
                  <th>bits</th>
                  <th>tips</th>
                  <th>subs</th>
                </tr>
              </thead>
              <tbody>
                {state.totals.map((t) => (
                  <tr key={t.guestId ?? 0}>
                    <td>{t.guestId ? (names.get(t.guestId) ?? 'guest') : 'yours'}</td>
                    <td>{t.effects}</td>
                    <td>{t.points}</td>
                    <td>{t.channelPoints}</td>
                    <td>{t.bits}</td>
                    <td>{Math.round(t.tips * 100) / 100}</td>
                    <td>{t.subs}</td>
                  </tr>
                ))}
                {state.totals.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="empty-note">
                      No effects this stream.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Before the first invite</h2>
          </div>
          <div className="form-card">
            {publicUrl ? (
              <>
                <p className="hint">
                  Guests sign in with your own Twitch app. Add this address once to its OAuth
                  Redirect URLs in the Twitch developer console:
                </p>
                <code className="mono">{`${publicUrl}/guest/callback`}</code>
              </>
            ) : (
              <p className="hint">
                Guest links need a public address: <code>public-api</code> has to be reachable from
                outside your network. When it is, fill in the address on the{' '}
                <Link href="/game-effects">Game Effects</Link> page. An invite adds the guest&apos;s
                subs and channel points; their chat works without it.
              </p>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
