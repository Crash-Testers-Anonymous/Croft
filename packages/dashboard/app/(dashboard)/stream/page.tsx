import { schema } from '@streamtool/db';
import { desc, eq, ne } from 'drizzle-orm';
import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { db } from '@/lib/db';
import { describeResult, TITLE_PLATFORMS } from '@/lib/stream-page';
import {
  refreshYoutubeBroadcasts,
  saveStreamSettings,
  setTitleEverywhere,
} from '@/lib/stream-page-actions';
import { AutoRefresh, StartTimeField } from './StreamClient';
import { AffixFields, TitleFields } from './TitleFields';

interface Broadcast {
  id: string;
  title: string;
  state: string;
  scheduledStartTime?: string;
  url: string;
  vertical: boolean;
  created: boolean;
  failed?: boolean;
}

const TONES = { ok: 'live', bad: 'off', muted: 'off' } as const;

async function load() {
  const results = schema.streamTitleResults;
  const [accounts, pushed, youtube, settings, posts] = await Promise.all([
    db().select().from(schema.platformAccounts).where(eq(schema.platformAccounts.role, 'streamer')),
    db().select().from(results).where(ne(results.title, '')).orderBy(desc(results.id)).limit(8),
    db()
      .select()
      .from(results)
      .where(eq(results.platform, 'youtube'))
      .orderBy(desc(results.id))
      .limit(5),
    db()
      .select()
      .from(schema.integrations)
      .where(eq(schema.integrations.name, 'dashboard-settings')),
    db().select().from(schema.goLivePosts).orderBy(desc(schema.goLivePosts.id)).limit(10),
  ]);
  return { accounts, pushed, youtube, config: settings[0]?.config ?? {}, posts };
}

export default async function StreamPage() {
  const { accounts, pushed, youtube, config, posts } = await load();
  const latest = pushed.filter((r) => r.batchId === pushed[0]?.batchId);
  const hasYoutube = accounts.some((a) => a.platform === 'youtube' && a.connectedAt);
  const answer = youtube.find((r) => r.data);
  const data = (answer?.data ?? {}) as {
    broadcasts?: Broadcast[];
    streams?: { id: string; title: string }[];
    otherScheduled?: number;
  };
  const waiting = [...latest, ...youtube.slice(0, 1)].some(
    (r) => describeResult(r).label === 'sending…',
  );
  const privacy = String(config.youtubePrivacy ?? 'public');
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  const prefix = text(config.youtubeVerticalPrefix);
  const suffix = text(config.youtubeVerticalSuffix);

  return (
    <>
      <AutoRefresh active={waiting} />
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Stream</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          One title for every platform, YouTube scheduling, and the posts that announce you are
          live.
        </p>

        <div className="section">
          <div className="section-head">
            <h2>Title</h2>
          </div>
          <ActionForm action={setTitleEverywhere} className="form-card" style={{ maxWidth: 640 }}>
            <TitleFields
              initialTitle={pushed[0]?.title ?? ''}
              youtube={hasYoutube}
              prefix={prefix}
              suffix={suffix}
            />
            {accounts.some((a) => a.platform === 'twitch' && a.connectedAt) ? (
              <div className="field">
                <label htmlFor="game">Twitch game</label>
                <input id="game" name="game" maxLength={100} placeholder="Just Chatting" />
                <div className="hint">The name as Twitch writes it. Empty: stays as it is.</div>
              </div>
            ) : null}
            {hasYoutube ? (
              <>
                <input type="hidden" name="youtube" value="1" />
                <Check
                  name="createIfNone"
                  label="If YouTube has no broadcast, create a scheduled one"
                  on={config.youtubeCreateIfNone === true}
                />
                <Check
                  name="createVertical"
                  label="Also create a vertical (Shorts) one"
                  on={config.youtubeCreateVertical === true}
                />
                <StartTimeField />
                <div className="field">
                  <label htmlFor="broadcastId">YouTube broadcast to change</label>
                  <select id="broadcastId" name="broadcastId" defaultValue="">
                    <option value="">The live one, or the next one</option>
                    {(data.broadcasts ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title || b.id} ({b.state})
                      </option>
                    ))}
                  </select>
                  <div className="hint">
                    To move a scheduled stream to another time, pick it here. With nothing picked, a
                    start time makes a new one unless Croft already made one within an hour of it.
                    Twitch and Kick change at once.
                  </div>
                </div>
                <PrivacyField id="pushPrivacy" value={privacy} />
              </>
            ) : null}
            <button type="submit" className="btn primary">
              Set title everywhere
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Where it went</h2>
            <span className="meta">
              {pushed[0] ? <LocalTime value={pushed[0].createdAt} /> : 'nothing sent yet'}
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>platform</th>
                  <th>result</th>
                  <th>details</th>
                </tr>
              </thead>
              <tbody>
                {TITLE_PLATFORMS.map((p) => {
                  const account = accounts.find((a) => a.platform === p.id);
                  const connected =
                    p.id === 'tiktok' ? Boolean(account?.username) : Boolean(account?.connectedAt);
                  const row = latest.find((r) => r.platform === p.id);
                  const view =
                    p.id === 'tiktok'
                      ? {
                          label: 'not possible',
                          tone: 'bad' as const,
                          detail:
                            'TikTok has no official API to set a LIVE title. Set it in the TikTok app or LIVE Studio.',
                        }
                      : row
                        ? describeResult(row)
                        : {
                            label: connected ? 'ready' : 'not connected',
                            tone: 'muted' as const,
                            detail: '',
                          };
                  return (
                    <tr key={p.id}>
                      <td>{p.label}</td>
                      <td>
                        <span className={`pill ${TONES[view.tone]}`}>{view.label}</span>
                      </td>
                      <td style={view.tone === 'bad' ? { color: 'var(--danger)' } : undefined}>
                        {view.detail}
                        {p.id === 'youtube'
                          ? ((row?.data as { broadcasts?: Broadcast[] })?.broadcasts ?? []).map(
                              (b) => (
                                <div key={b.id}>
                                  {b.vertical ? 'vertical' : 'horizontal'}: {b.title}
                                  {b.failed ? ' (not renamed)' : ''}
                                </div>
                              ),
                            )
                          : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {hasYoutube ? (
          <div className="section">
            <div className="section-head">
              <h2>YouTube broadcasts</h2>
              <ActionForm action={refreshYoutubeBroadcasts}>
                <button type="submit" className="btn">
                  Refresh
                </button>
              </ActionForm>
            </div>
            <div className="table-wrap" style={{ marginBottom: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>title</th>
                    <th>state</th>
                    <th>start</th>
                    <th>format</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.broadcasts ?? []).map((b) => (
                    <tr key={b.id}>
                      <td>
                        <a href={b.url} target="_blank" rel="noreferrer" className="link-btn">
                          {b.title || b.id}
                        </a>
                        {b.created ? <span className="meta"> · just created</span> : null}
                      </td>
                      <td>{b.state}</td>
                      <td>
                        {b.scheduledStartTime ? <LocalTime value={b.scheduledStartTime} /> : '—'}
                      </td>
                      <td>{b.vertical ? 'vertical / Shorts' : 'regular'}</td>
                    </tr>
                  ))}
                  {(data.broadcasts ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="empty-note">
                        Nothing to show. Press Refresh or set a title.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            {data.otherScheduled ? (
              <p className="hint">
                {data.otherScheduled} other scheduled broadcast(s) were left as they are.
              </p>
            ) : null}
            <ActionForm action={saveStreamSettings} className="form-card" style={{ maxWidth: 640 }}>
              <p className="hint">
                Saved choices, also used by the quick title box and the stream.set_title action.
                YouTube&apos;s API cannot mark a broadcast as vertical. Croft knows the vertical one
                by the stream key your vertical encoder sends to: set that key below once. A
                broadcast picked on the Settings page, or one Croft made as vertical, comes first.
              </p>
              <Check
                name="createIfNone"
                label="Create a broadcast when there is none"
                on={config.youtubeCreateIfNone === true}
              />
              <Check
                name="createVertical"
                label="Also create the vertical one"
                on={config.youtubeCreateVertical === true}
              />
              <Check
                name="madeForKids"
                label="New broadcasts are made for kids"
                on={config.youtubeMadeForKids === true}
              />
              <PrivacyField id="savedPrivacy" value={privacy} />
              <KeyField
                name="streamId"
                label="Stream key for the regular broadcast"
                none="First reusable key"
                value={String(config.youtubeStreamId ?? '')}
                streams={data.streams ?? []}
              />
              <KeyField
                name="verticalStreamId"
                label="Stream key for the vertical broadcast"
                none="None (pick it in YouTube Studio)"
                value={String(config.youtubeVerticalStreamId ?? '')}
                streams={data.streams ?? []}
              />
              <AffixFields title={pushed[0]?.title ?? ''} prefix={prefix} suffix={suffix} />
              <button type="submit" className="btn primary">
                Save
              </button>
            </ActionForm>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Go-live posts</h2>
            <a className="link-btn" href="/integrations">
              Set up Bluesky and Mastodon →
            </a>
          </div>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            Twitch, YouTube, TikTok and Kick tell Croft when you go live. Kick needs the webhook
            address set on your Kick app.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>network</th>
                  <th>status</th>
                  <th>post</th>
                  <th>note</th>
                </tr>
              </thead>
              <tbody>
                {posts.map((p) => (
                  <tr key={p.id}>
                    <td>{p.network}</td>
                    <td>{p.status}</td>
                    <td style={{ whiteSpace: 'pre-line' }}>{p.text ?? '—'}</td>
                    <td>{p.detail}</td>
                  </tr>
                ))}
                {posts.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      No posts yet.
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

function Check({ name, label, on }: { name: string; label: string; on: boolean }) {
  return (
    <div className="field">
      <label style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <input type="checkbox" className="checkbox-toggle" name={name} defaultChecked={on} />
        {label}
      </label>
    </div>
  );
}

function PrivacyField({ id, value }: { id: string; value: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>Visibility of a new broadcast</label>
      <select id={id} name="privacy" defaultValue={value}>
        <option value="public">public</option>
        <option value="unlisted">unlisted</option>
        <option value="private">private</option>
      </select>
    </div>
  );
}

function KeyField({
  name,
  label,
  none,
  value,
  streams,
}: {
  name: string;
  label: string;
  none: string;
  value: string;
  streams: { id: string; title: string }[];
}) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <select id={name} name={name} defaultValue={value} key={streams.length}>
        <option value="">{none}</option>
        {value && !streams.some((s) => s.id === value) ? (
          <option value={value}>saved key (press Refresh to list)</option>
        ) : null}
        {streams.map((s) => (
          <option key={s.id} value={s.id}>
            {s.title}
          </option>
        ))}
      </select>
    </div>
  );
}
