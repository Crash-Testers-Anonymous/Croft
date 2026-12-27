import { schema } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';
import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { ResultForm } from '@/components/ResultForm';
import { Toggle } from '@/components/Toggle';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { db } from '@/lib/db';
import type { GameEffectsState, GameRow, RequestRow } from '@/lib/game-effects';
import {
  addGame,
  addOwnEffect,
  cancelRequest,
  checkGame,
  deleteGame,
  importModEffects,
  newGameToken,
  playGame,
  saveGame,
  saveSettings,
  setEnabled,
  setPaused,
  unblockViewer,
} from '@/lib/game-effects-actions';
import { EffectEditor } from './EffectEditor';

const METHODS: Record<string, string> = {
  points: 'points',
  channel_points: 'channel points',
  bits: 'bits',
  tip: 'tip',
  gift: 'gift',
  sub: 'sub',
  gift_sub: 'gift subs',
  free: 'free',
  test: 'try-out',
};

/** One word for the state, and what happened to the payment. */
function requestState(r: RequestRow): {
  label: string;
  tone: 'live' | 'warn' | 'off';
  note: string;
} {
  if (r.undoing) return { label: 'undoing', tone: 'warn', note: r.error ?? '' };
  if (r.starting) return { label: 'starting', tone: 'live', note: '' };
  if (r.status === 'running') return { label: 'on', tone: 'live', note: '' };
  if (r.status === 'queued') return { label: 'waiting', tone: 'off', note: '' };
  if (r.status === 'done') return { label: 'done', tone: 'off', note: '' };
  const back =
    r.refundState === 'sent' || r.refundState === 'pending'
      ? 'giving it back'
      : r.refundKind === 'points_instead'
        ? `${r.refundPoints} points instead (on ${r.platform})`
        : r.refundKind
          ? 'given back'
          : '';
  return { label: 'failed', tone: 'warn', note: [r.error, back].filter(Boolean).join('; ') };
}

function GameCard({ game, active }: { game: GameRow; active: boolean }) {
  const links = game.connector === 'mod' || game.connector === 'keys';
  return (
    <div className="card">
      <div className="card-top">
        <div>
          <div className="card-name">{game.name}</div>
          <div className="card-kind">
            {links
              ? game.link
                ? `connected: ${game.link.name}`
                : 'not connected'
              : game.connector === 'minecraft'
                ? 'Minecraft integration'
                : `RCON server ${game.connectorRef ?? '(only one)'}`}
          </div>
        </div>
        {active ? <span className="pill live">on the menu</span> : null}
      </div>
      <div className="card-actions">
        {active ? null : (
          <ResultForm action={playGame.bind(null, game.id)}>
            <button type="submit" className="link-btn">
              Play this
            </button>
          </ResultForm>
        )}
        <ResultForm action={checkGame.bind(null, game.id)}>
          <button type="submit" className="link-btn">
            Check connection
          </button>
        </ResultForm>
        {links ? (
          <ResultForm action={newGameToken.bind(null, game.id)}>
            <button type="submit" className="link-btn">
              New token
            </button>
          </ResultForm>
        ) : null}
        {game.connector === 'mod' ? (
          <ResultForm action={importModEffects.bind(null, game.id)}>
            <button type="submit" className="link-btn">
              Get effects from the mod
            </button>
          </ResultForm>
        ) : null}
      </div>
      <details>
        <summary className="link-btn">Settings</summary>
        <ResultForm action={saveGame.bind(null, game.id)}>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor={`game${game.id}_name`}>Name</label>
            <input
              id={`game${game.id}_name`}
              name="name"
              maxLength={100}
              defaultValue={game.name}
            />
          </div>
          <div className="field">
            <label htmlFor={`game${game.id}_player`}>Your name in the game</label>
            <input
              id={`game${game.id}_player`}
              name="playerName"
              maxLength={64}
              defaultValue={game.playerName ?? ''}
            />
          </div>
          {game.connector === 'rcon' ? (
            <div className="field">
              <label htmlFor={`game${game.id}_ref`}>RCON server</label>
              <input
                id={`game${game.id}_ref`}
                name="connectorRef"
                maxLength={100}
                defaultValue={game.connectorRef ?? ''}
              />
              <div className="hint">Its name under Integrations → Game server (RCON)</div>
            </div>
          ) : null}
          <button type="submit" className="btn primary">
            Save
          </button>
        </ResultForm>
        <ResultForm action={deleteGame.bind(null, game.id)}>
          <button
            type="submit"
            className="link-btn"
            style={{ color: 'var(--danger)', marginTop: 12 }}
          >
            Remove game and its effects
          </button>
        </ResultForm>
      </details>
    </div>
  );
}

export default async function GameEffectsPage() {
  const role = (await getCurrentUserRole())?.role;
  const canEdit = role === 'owner' || role === 'editor';
  const canPause = canEdit || role === 'mod';
  let state: GameEffectsState;
  let platforms: string[] = [];
  try {
    state = await core.get<GameEffectsState>('/game-effects');
    const rows = await db()
      .select({ platform: schema.platformAccounts.platform })
      .from(schema.platformAccounts)
      .where(
        and(
          eq(schema.platformAccounts.role, 'streamer'),
          eq(schema.platformAccounts.enabled, true),
        ),
      );
    platforms = rows.map((r) => r.platform);
  } catch (err) {
    return (
      <div className="page">
        <h1>Game Effects</h1>
        <div className="callout danger">
          <div>
            <b>core unreachable.</b> {err instanceof Error ? err.message : ''}
          </div>
        </div>
      </div>
    );
  }
  const { settings, games, effects, requests } = state;
  const active = games.find((g) => g.id === settings.activeGameId);
  const guestName = new Map(state.guests.map((g) => [g.id, g.name]));

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Game Effects</h1>
        </div>
        <div className="topbar-spacer" />
        {canPause && settings.enabled ? (
          <ActionForm action={setPaused.bind(null, !settings.paused)}>
            <button type="submit" className={`btn ${settings.paused ? 'primary' : 'danger'}`}>
              {settings.paused ? 'Resume effects' : 'Pause everything'}
            </button>
          </ActionForm>
        ) : null}
      </div>
      <div className="page">
        <p className="page-intro">
          Viewers pay with points, channel points, bits, tips or subs to change the game while you
          play. They use <code>!effect</code> in chat or the menu page. What the game does not
          confirm is given back. <Link href="/game-effects/guests">Playing with a guest</Link> has
          its own page.
        </p>

        {!state.canReturnChannelPoints && effects.some((e) => e.rewardTitle) ? (
          <div className="callout">
            <div>
              <b>Croft cannot give channel points back.</b> Reconnect Twitch on the{' '}
              <Link href="/platforms">Platforms page</Link> to allow it. Until then viewers get
              loyalty points instead.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Status</h2>
          </div>
          <div className="form-card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            {canEdit ? (
              <Toggle
                id={0}
                defaultOn={settings.enabled}
                action={setEnabled}
                label="Game effects on"
              />
            ) : null}
            <div>
              {!settings.enabled
                ? 'Off. Nobody can ask for effects.'
                : settings.paused
                  ? 'Paused. Waiting effects are kept.'
                  : !active
                    ? 'On, but no game is chosen.'
                    : state.live || settings.allowOffline
                      ? `On, for ${active.name}.`
                      : `On, for ${active.name}. Starts when you are live.`}
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Queue and history</h2>
            <span className="meta">
              {requests.filter((r) => r.status === 'queued').length} waiting,{' '}
              {requests.filter((r) => r.status === 'running').length} on
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>effect</th>
                  <th>viewer</th>
                  <th>paid with</th>
                  <th>state</th>
                  <th>asked</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {requests.slice(0, 20).map((r) => {
                  const s = requestState(r);
                  const open = r.status === 'queued' || r.status === 'running' || r.undoing;
                  return (
                    <tr key={r.id}>
                      <td>{r.effectName}</td>
                      <td>
                        {r.shownName}
                        {r.guestId ? ` (${guestName.get(r.guestId) ?? 'guest'})` : ''}
                      </td>
                      <td className="mono">
                        {r.paidAmount ? `${Math.round(r.paidAmount * 100) / 100} ` : ''}
                        {METHODS[r.method] ?? r.method}
                      </td>
                      <td>
                        <span className={`pill ${s.tone}`}>{s.label}</span> {s.note}
                      </td>
                      <td className="mono">
                        <LocalTime value={r.createdAt} time />
                      </td>
                      <td>
                        {open && canPause ? (
                          <ResultForm action={cancelRequest.bind(null, r.id)}>
                            <button type="submit" className="link-btn">
                              {r.undoing ? 'Stop trying' : 'Take back'}
                            </button>
                          </ResultForm>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
                {requests.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      Nobody asked for an effect yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Games</h2>
          </div>
          <div className="grid" style={{ marginBottom: 12 }}>
            {games.map((g) => (
              <GameCard key={g.id} game={g} active={g.id === active?.id} />
            ))}
          </div>
          {canEdit ? (
            <ResultForm action={addGame} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="add_pack">Add a game</label>
                  <select id="add_pack" name="packId">
                    {state.packs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.effects ? ` (${p.effects} effects)` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="add_player">Your name in the game</label>
                  <input id="add_player" name="playerName" maxLength={64} />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Add
              </button>
              <details style={{ marginTop: 12 }}>
                <summary className="link-btn">What each game needs</summary>
                <ul className="hint" style={{ paddingLeft: 18 }}>
                  {state.packs.map((p) => (
                    <li key={p.id}>
                      <b>{p.name}:</b> {p.note}
                      {p.needsPlayer ? ` Player name: ${p.playerHelp}.` : ''}
                    </li>
                  ))}
                </ul>
              </details>
            </ResultForm>
          ) : null}
        </div>

        {active ? (
          <div className="section">
            <div className="section-head">
              <h2>Effects for {active.name}</h2>
              <span className="meta">
                {effects.filter((e) => e.enabled).length}/{effects.length} on
              </span>
            </div>
            <div className="grid">
              {effects.map((e) => (
                <EffectEditor key={e.id} effect={e} canEdit={canEdit} />
              ))}
            </div>
            {effects.length === 0 ? <div className="empty-note">No effects yet.</div> : null}
            {canEdit && active.connector !== 'mod' ? (
              <details style={{ marginTop: 14 }}>
                <summary className="link-btn">Write your own effect</summary>
                <ResultForm
                  action={addOwnEffect.bind(null, active.id, active.connector)}
                  className="form-card"
                >
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="own_name">Name</label>
                      <input id="own_name" name="name" required maxLength={60} />
                    </div>
                    <div className="field">
                      <label htmlFor="own_kind">Kind</label>
                      <select id="own_kind" name="kind">
                        <option value="good">good for you</option>
                        <option value="bad">bad for you</option>
                        <option value="neutral">neutral</option>
                      </select>
                    </div>
                  </div>
                  {active.connector === 'keys' ? (
                    <div className="field">
                      <label htmlFor="own_keys">Keys, one per line</label>
                      <textarea id="own_keys" name="keys" rows={3} placeholder="space 200" />
                      <div className="hint">
                        A key and how long to hold it in milliseconds. Without a number it is held
                        for the whole length. Letters, numbers, space, shift, tab, escape and the
                        arrows.
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="field">
                        <label htmlFor="own_run">Commands, one per line</label>
                        <textarea id="own_run" name="run" rows={3} required className="mono" />
                        <div className="hint">
                          {
                            '{player}, {seconds} and {request} are filled in. After " => " put the reply that proves it worked (a regular expression); without it every reply counts that is not empty and not an error.'
                          }
                        </div>
                      </div>
                      <div className="field">
                        <label htmlFor="own_undo">Commands that undo it</label>
                        <textarea id="own_undo" name="undo" rows={2} className="mono" />
                        <div className="hint">Needed when it has a length.</div>
                      </div>
                    </>
                  )}
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="own_points">Loyalty points</label>
                      <input id="own_points" name="pricePoints" type="number" min={0} />
                    </div>
                    <div className="field">
                      <label htmlFor="own_length">Length (seconds)</label>
                      <input
                        id="own_length"
                        name="durationSeconds"
                        type="number"
                        min={0}
                        defaultValue={0}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="own_cooldown">Cooldown (seconds)</label>
                      <input
                        id="own_cooldown"
                        name="cooldownSeconds"
                        type="number"
                        min={0}
                        defaultValue={60}
                      />
                    </div>
                  </div>
                  <button type="submit" className="btn primary">
                    Add effect
                  </button>
                </ResultForm>
              </details>
            ) : null}
          </div>
        ) : null}

        {canEdit ? (
          <div className="section">
            <div className="section-head">
              <h2>Rules</h2>
            </div>
            <ResultForm action={saveSettings} className="form-card">
              <div className="field">
                <label htmlFor="set_url">Public address of the viewer menu</label>
                <input
                  id="set_url"
                  name="publicUrl"
                  type="url"
                  placeholder="https://viewers.example.com"
                  defaultValue={settings.publicUrl ?? ''}
                />
                <div className="hint">
                  Where <code>public-api</code> can be reached from outside your network.{' '}
                  {settings.publicUrl ? (
                    <a href={`${settings.publicUrl}/effects/menu`} target="_blank" rel="noreferrer">
                      Open the menu
                    </a>
                  ) : (
                    'The viewer menu and guest links need a public address. Without one, leave this empty: viewers can still use !effect in chat.'
                  )}
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="set_parallel">Effects at the same time</label>
                  <input
                    id="set_parallel"
                    name="maxParallel"
                    type="number"
                    min={1}
                    max={10}
                    defaultValue={settings.maxParallel}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set_queue">Longest queue</label>
                  <input
                    id="set_queue"
                    name="maxQueue"
                    type="number"
                    min={1}
                    max={500}
                    defaultValue={settings.maxQueue}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set_wait">Give back after waiting (seconds)</label>
                  <input
                    id="set_wait"
                    name="maxWaitSeconds"
                    type="number"
                    min={30}
                    max={7200}
                    defaultValue={settings.maxWaitSeconds}
                  />
                </div>
              </div>
              <div className="hint" style={{ marginBottom: 8 }}>
                Bits, tips and subs cannot be given back by us. When such an effect does not work,
                the viewer gets loyalty points instead, and chat says so:
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="set_bit">Points per bit</label>
                  <input
                    id="set_bit"
                    name="pointsPerBit"
                    type="number"
                    min={0}
                    step="0.1"
                    defaultValue={settings.pointsPerBit}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set_tip">Points per 1.00 tipped</label>
                  <input
                    id="set_tip"
                    name="pointsPerTip"
                    type="number"
                    min={0}
                    step="0.1"
                    defaultValue={settings.pointsPerTip}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set_sub">Points per sub</label>
                  <input
                    id="set_sub"
                    name="pointsPerSub"
                    type="number"
                    min={0}
                    defaultValue={settings.pointsPerSub}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="set_chat">The bot answers paid requests in chat</label>
                <input
                  id="set_chat"
                  name="chatReplies"
                  type="checkbox"
                  className="checkbox-toggle"
                  defaultChecked={settings.chatReplies}
                />
              </div>
              <div className="field">
                <label htmlFor="set_offline">Also when the stream is offline</label>
                <input
                  id="set_offline"
                  name="allowOffline"
                  type="checkbox"
                  className="checkbox-toggle"
                  defaultChecked={settings.allowOffline}
                />
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ResultForm>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Overlay</h2>
          </div>
          <p className="hint">
            Add <code>/overlays/game-effects</code> as a browser source. Its link and settings
            (side, size, queue, totals, sound) are on the{' '}
            <Link href="/overlays">Overlays page</Link>.
          </p>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>What works where</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>platform</th>
                  <th>viewers can pay with</th>
                  <th>not possible</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['twitch', 'points, channel points, bits, subs, the menu page', ''],
                  [
                    'youtube',
                    'points, Super Chat, memberships',
                    'the menu page: it only knows Twitch sign-ins',
                  ],
                  [
                    'tiktok',
                    'points, gifts',
                    'answers in chat and minimum levels: Croft cannot send to TikTok chat or see who is a mod',
                  ],
                  [
                    'kick',
                    'points, subs',
                    'answers in chat and minimum levels: Croft does not have those for Kick yet',
                  ],
                ].map(([name, yes, no]) => (
                  <tr key={name}>
                    <td>
                      {name} {platforms.includes(name) ? '' : '(not connected)'}
                    </td>
                    <td>{yes}</td>
                    <td>{no}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {state.blocks.length > 0 ? (
          <div className="section">
            <div className="section-head">
              <h2>Cannot ask for effects</h2>
              <span className="meta">banned or timed out in chat</span>
            </div>
            <div className="table-wrap">
              <table>
                <tbody>
                  {state.blocks.map((b) => (
                    <tr key={b.id}>
                      <td>{b.username}</td>
                      <td className="mono">{b.platform}</td>
                      <td className="mono">
                        {b.until ? <LocalTime value={b.until} time /> : 'until you allow it'}
                      </td>
                      <td>
                        {canPause ? (
                          <ResultForm action={unblockViewer.bind(null, b.id)}>
                            <button type="submit" className="link-btn">
                              Allow again
                            </button>
                          </ResultForm>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
