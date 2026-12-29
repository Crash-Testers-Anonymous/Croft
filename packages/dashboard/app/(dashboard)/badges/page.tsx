import { DEFAULT_THEME, type Theme } from '@streamtool/shared/theme';
import { ActionForm } from '@/components/ActionForm';
import {
  createBadgeAction,
  deleteBadgeAction,
  grantBadgeAction,
  revokeBadgeAction,
} from '@/lib/chat-feature-actions';
import { core } from '@/lib/core';
import { overlaysApi } from '@/lib/overlays';

interface Badge {
  id: number;
  name: string;
  symbol: string;
  colour: string;
  image: string | null;
}

interface Grant {
  platform: string;
  username: string;
  badge: string;
}

const SYMBOLS = ['star', 'crown', 'heart', 'trophy', 'flame', 'gem'];
const PLATFORMS = ['twitch', 'youtube', 'tiktok', 'kick'];

export default async function BadgesPage() {
  const theme = await core.get<Theme>('/theme').catch(() => DEFAULT_THEME);
  let badges: Badge[] = [];
  let grants: Grant[] = [];
  let images: { id: number; name: string; fileName: string; kind: string }[] = [];
  let error: string | null = null;

  try {
    const [state, assets] = await Promise.all([
      core.get<{ badges: Badge[]; grants: Grant[] }>('/chat-badges'),
      overlaysApi.get<typeof images>('/overlays/assets'),
    ]);
    badges = state.badges;
    grants = state.grants;
    images = assets.filter((a) => a.kind === 'image');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Chat Badges</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Badges you hand out yourself, for winners or regulars. Both chat boxes show them before
          the name. Themes and Twitch pronouns are settings of each chat box on the Overlays page.
          An action can hand a badge out with the <code>badge.grant</code> step.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Could not load.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Badges</h2>
          </div>
          <div className="form-card">
            <div className="table-wrap">
              <table>
                <tbody>
                  {badges.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <b>{b.name}</b>
                      </td>
                      <td className="mono">{b.image ? 'own image' : `${b.symbol} ${b.colour}`}</td>
                      <td>
                        <ActionForm action={deleteBadgeAction.bind(null, b.id)}>
                          <button type="submit" className="btn secondary">
                            Delete
                          </button>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                  {badges.length === 0 ? (
                    <tr>
                      <td className="empty-note">No badges yet.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
          <ActionForm action={createBadgeAction} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="badge-name">Name</label>
                <input id="badge-name" name="name" maxLength={40} required />
              </div>
              <div className="field">
                <label htmlFor="badge-symbol">Symbol</label>
                <select id="badge-symbol" name="symbol">
                  {SYMBOLS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="badge-colour">Colour</label>
                <input id="badge-colour" name="colour" type="color" defaultValue={theme.primary} />
              </div>
              <div className="field">
                <label htmlFor="badge-image">Or your own image</label>
                <select id="badge-image" name="image">
                  <option value="">none</option>
                  {images.map((a) => (
                    <option key={a.id} value={a.fileName}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <div className="hint">Upload images on the Overlays page.</div>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Create badge
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Who has one</h2>
          </div>
          <ActionForm action={grantBadgeAction} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="grant-badge">Badge</label>
                <select id="grant-badge" name="badge">
                  {badges.map((b) => (
                    <option key={b.id} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="grant-platform">Platform</label>
                <select id="grant-platform" name="platform">
                  {PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="grant-user">Username</label>
                <input id="grant-user" name="username" maxLength={100} required />
                <div className="hint">YouTube: the channel id (starts with UC), not the name.</div>
              </div>
            </div>
            <button type="submit" className="btn primary" disabled={badges.length === 0}>
              Give badge
            </button>
          </ActionForm>
          <div className="form-card">
            <div className="table-wrap">
              <table>
                <tbody>
                  {grants.map((g) => (
                    <tr key={`${g.badge}:${g.platform}:${g.username}`}>
                      <td>{g.username}</td>
                      <td className="mono">{g.platform}</td>
                      <td>{g.badge}</td>
                      <td>
                        <ActionForm
                          action={revokeBadgeAction.bind(null, g.badge, g.platform, g.username)}
                        >
                          <button type="submit" className="btn secondary">
                            Take back
                          </button>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                  {grants.length === 0 ? (
                    <tr>
                      <td className="empty-note">Nobody yet.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
