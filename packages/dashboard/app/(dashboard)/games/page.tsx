import {
  GAME_IDS,
  GAMES,
  type GameId,
  type GameSettings,
  MAX_CUSTOM_EMOTES,
} from '@streamtool/shared/games';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { saveGameSettings, startGame, stopGame, toggleGame } from '@/lib/games-actions';
import { overlayPublicUrl } from '@/lib/overlays';

interface Games {
  settings: Record<GameId, GameSettings>;
  running: { game: GameId; status: string }[];
}

const STARTABLE: GameId[] = ['boss', 'word', 'trivia', 'emote', 'pokemon'];

export default async function GamesPage() {
  // Overlay addresses carry the overlays token, so this page is for the same people as /overlays.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let games: Games | null = null;
  let error: string | null = null;
  try {
    games = await core.get<Games>('/games');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Points games</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Chat games for your loyalty points. Points are play money with no cash value. Every game
          is off until you switch it on, which also enables its chat commands (change who may use
          them under Commands). The server decides every result; the overlay only shows it.
        </p>
        <div className="callout">
          <div>
            Chat replies go to Twitch, YouTube and Kick. TikTok has no way to send chat, so TikTok
            viewers can play but only see results on screen. Channel-point rewards exist only on
            Twitch; the Rewards Store works everywhere.
          </div>
        </div>
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        {games
          ? GAME_IDS.map((id, index) => {
              const def = GAMES[id];
              const settings = games.settings[id];
              const running = games.running.some((r) => r.game === id);
              return (
                <div className="section" key={id}>
                  <div className="section-head">
                    <h2>{def.title}</h2>
                    <span className="meta">{running ? 'running now' : ''}</span>
                    <Toggle
                      id={index}
                      defaultOn={settings.enabled}
                      action={toggleGame}
                      label={`${def.title} on`}
                    />
                  </div>
                  <p className="page-intro">{def.summary}</p>
                  <p className="page-intro">
                    Browser source (1920×1080):{' '}
                    <code>{overlayPublicUrl(`/overlays/${def.overlay}`)}</code>
                  </p>

                  <details className="form-card">
                    <summary>Settings and limits</summary>
                    <ActionForm action={saveGameSettings.bind(null, id)}>
                      <div className="field-row">
                        {def.fields.map((field) => (
                          <div className="field" key={field.key}>
                            <label htmlFor={`${id}-${field.key}`}>{field.label}</label>
                            <input
                              id={`${id}-${field.key}`}
                              name={field.key}
                              type="number"
                              min={field.min}
                              max={field.max}
                              defaultValue={settings.values[field.key]}
                            />
                          </div>
                        ))}
                      </div>
                      {id === 'emote' ? (
                        <div className="field">
                          <label htmlFor="emotes">
                            Your own emotes (name and image address per line, up to{' '}
                            {MAX_CUSTOM_EMOTES}). Leave empty to use your channel&apos;s 7TV and
                            BTTV emotes, or the global ones.
                          </label>
                          <textarea
                            id="emotes"
                            name="emotes"
                            rows={4}
                            defaultValue={settings.emotes
                              .map((e) => `${e.name} ${e.url}`)
                              .join('\n')}
                          />
                        </div>
                      ) : null}
                      <button type="submit" className="btn primary">
                        Save
                      </button>
                    </ActionForm>
                  </details>

                  {settings.enabled && STARTABLE.includes(id) ? (
                    <ActionForm action={startGame.bind(null, id)} className="form-card">
                      {id === 'boss' ? (
                        <div className="field">
                          <label htmlFor="boss-name">Boss name (optional)</label>
                          <input id="boss-name" name="name" maxLength={32} />
                        </div>
                      ) : null}
                      <button type="submit" className="btn secondary">
                        Start a round
                      </button>
                    </ActionForm>
                  ) : null}
                  {running ? (
                    <ActionForm action={stopGame.bind(null, id)}>
                      <button type="submit" className="btn secondary">
                        Stop and refund
                      </button>
                    </ActionForm>
                  ) : null}
                </div>
              );
            })
          : null}

        <p className="page-intro">
          Trivia questions come from the Open Trivia Database (CC BY-SA 4.0). The word list is
          ENABLE (public domain). Pokémon names and sprites are fetched from PokeAPI when a round
          starts. Sound, volume and how long a result stays up are set per overlay on the{' '}
          <a href="/overlays">Overlays</a> page.
        </p>
      </div>
    </>
  );
}
