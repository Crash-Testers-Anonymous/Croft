import {
  getMonthLeaders,
  getViewerSettings,
  hasTwitchScope,
  listSeenViewers,
  schema,
  seenViewerLabel,
  type ViewerSettings,
  viewerMonth,
} from '@streamtool/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { db } from '@/lib/db';
import {
  deleteWalkonAction,
  saveCheckinSettingsAction,
  saveHiddenViewersAction,
  saveRankSettingsAction,
  saveWalkonAction,
  setViewerFeatureAction,
  testWalkonAction,
} from '@/lib/viewer-actions';
import { type FeatureState, featureStates, VIEWER_FEATURES } from '@/lib/viewer-features';

export const dynamic = 'force-dynamic';

async function load() {
  const stepTypes = VIEWER_FEATURES.flatMap((f) => [...f.steps]);
  const [settings, rows, walkons, assets, streaks, leaders, seen, twitch, chatters] =
    await Promise.all([
      getViewerSettings(db()),
      db()
        .select({
          id: schema.actions.id,
          name: schema.actions.name,
          enabled: schema.actions.enabled,
          stepType: schema.actionSteps.stepType,
        })
        .from(schema.actions)
        .innerJoin(schema.actionSteps, eq(schema.actionSteps.actionId, schema.actions.id))
        .where(inArray(schema.actionSteps.stepType, stepTypes)),
      db().select().from(schema.viewerWalkons).orderBy(schema.viewerWalkons.displayName),
      db().select().from(schema.overlayAssets).orderBy(schema.overlayAssets.name),
      db()
        .select()
        .from(schema.viewerCheckins)
        .orderBy(desc(schema.viewerCheckins.streak), desc(schema.viewerCheckins.total))
        .limit(10),
      getMonthLeaders(db(), viewerMonth(), 'points', 10),
      listSeenViewers(db()),
      db()
        .select({ id: schema.platformAccounts.id })
        .from(schema.platformAccounts)
        .where(
          and(
            eq(schema.platformAccounts.platform, 'twitch'),
            eq(schema.platformAccounts.enabled, true),
          ),
        ),
      hasTwitchScope(db(), 'moderator:read:chatters'),
    ]);
  return {
    settings,
    features: featureStates(rows),
    walkons,
    assets,
    streaks,
    leaders,
    seen,
    noChatters: twitch.length > 0 && !chatters,
  };
}

function Switch({ feature }: { feature: FeatureState }) {
  return (
    <div className="form-card">
      <span className={feature.on ? 'pill live' : 'pill off'}>{feature.on ? 'on' : 'off'}</span>
      <ActionForm action={setViewerFeatureAction.bind(null, feature.key, !feature.on)}>
        <button
          type="submit"
          className={feature.on ? 'btn secondary' : 'btn primary'}
          disabled={feature.actions.length === 0}
        >
          {feature.on ? 'Turn off' : 'Turn on'}
        </button>
      </ActionForm>
      {feature.missing.length > 0 ? (
        <div className="callout danger">
          <div>
            No action runs <code>{feature.missing.join(', ')}</code>. An action with the same name
            existed before the upgrade, or it was deleted; add the step on the{' '}
            <Link href="/actions">Actions</Link> page.
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default async function ViewersPage({
  searchParams,
}: {
  searchParams: Promise<{ walkon?: string; viewer?: string }>;
}) {
  const { walkon, viewer } = await searchParams;
  const walkonError =
    walkon === 'none'
      ? `Nobody Croft has seen is called “${viewer ?? ''}”. They need to chat once first.`
      : walkon === 'many'
        ? `More than one viewer is called “${viewer ?? ''}”. Pick one from the list.`
        : '';
  let data: Awaited<ReturnType<typeof load>> | null = null;
  let error = '';
  try {
    data = await load();
  } catch (err) {
    error = err instanceof Error ? err.message : 'database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Check-in &amp; Ranks</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Check-ins and streaks, lurking, viewer ranks and walk-ons. Everything starts off. The
          overlays (<code>stamp-card</code>, <code>lurkers</code>, <code>viewer-podium</code>,{' '}
          <code>walk-on</code>) are added to OBS and styled on the{' '}
          <Link href="/overlays">Overlays</Link> page.
        </p>
        <div className="callout">
          <div>
            <b>What each platform can do.</b> Check-in by channel points is Twitch only. TikTok does
            not let Croft send chat replies (the overlays still work). Kick tells Croft that you are
            live through its webhooks; without them Kick viewers can only check in, walk on or earn
            watch time while you are also live on Twitch, YouTube or TikTok. Watched hours come from
            Twitch&rsquo;s list of who is in chat and TikTok&rsquo;s joins; YouTube and Kick have no
            such list, so a viewer there counts for 10 minutes after each chat message. Bots and
            your own accounts are left out.
          </div>
        </div>
        {data?.noChatters ? (
          <div className="callout danger">
            <div>
              <b>No Twitch watch time yet.</b> Reconnect Twitch on the{' '}
              <Link href="/platforms">Platforms</Link> page to grant reading who is in chat
              (moderator:read:chatters). A bot account also has to be a moderator.
            </div>
          </div>
        ) : null}
        {data ? (
          <Sections {...data} walkonError={walkonError} />
        ) : (
          <div className="callout danger">
            <div>
              <b>Could not load.</b> {error}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function Lines({
  name,
  label,
  hint,
  value,
}: {
  name: keyof ViewerSettings;
  label: string;
  hint: string;
  value: string[];
}) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <textarea id={name} name={name} rows={5} defaultValue={value.join('\n')} />
      <div className="hint">{hint}</div>
    </div>
  );
}

function Sections({
  settings,
  features,
  walkons,
  assets,
  streaks,
  leaders,
  seen,
  walkonError,
}: Awaited<ReturnType<typeof load>> & { walkonError: string }) {
  const [checkin, lurk, rank, walkon] = features;
  const assetName = (file: string) => assets.find((a) => a.fileName === file)?.name ?? '—';
  return (
    <>
      <div className="section">
        <div className="section-head">
          <h2>{checkin.label}</h2>
        </div>
        <p className="hint">
          <code>!checkin</code> or a channel point reward, once per stream. Streaks count streams in
          a row; going live on two platforms at once is one stream.
        </p>
        <Switch feature={checkin} />
        <ActionForm action={saveCheckinSettingsAction} className="form-card">
          <div className="field">
            <label htmlFor="rewardTitle">Channel point reward title (Twitch)</label>
            <input
              id="rewardTitle"
              name="rewardTitle"
              maxLength={100}
              defaultValue={settings.rewardTitle}
            />
            <div className="hint">
              The exact title of your reward; leave empty for the command only. Pause the reward
              while offline, or viewers spend points without checking in.
            </div>
          </div>
          <Lines
            name="milestones"
            label="Milestone bonuses"
            hint="One per line, streams:points. 5:100 gives 100 points at a streak of 5."
            value={settings.milestones}
          />
          <button type="submit" className="btn primary">
            Save
          </button>
        </ActionForm>
        {streaks.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>viewer</th>
                  <th>platform</th>
                  <th>streak</th>
                  <th>best</th>
                  <th>check-ins</th>
                </tr>
              </thead>
              <tbody>
                {streaks.map((s) => (
                  <tr key={s.id}>
                    <td>{s.username}</td>
                    <td className="mono">{s.platform}</td>
                    <td className="num mono">{s.streak}</td>
                    <td className="num mono">{s.bestStreak}</td>
                    <td className="num mono">{s.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <div className="section">
        <div className="section-head">
          <h2>{lurk.label}</h2>
        </div>
        <p className="hint">
          <code>!lurk</code> thanks the viewer and lists them on the lurkers overlay. Their next
          message takes them off and says how long they were away.
        </p>
        <Switch feature={lurk} />
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Ranks and viewer of the month</h2>
        </div>
        <p className="hint">
          <code>!rank</code> answers with the viewer&rsquo;s rank. The viewer-podium overlay shows
          this month&rsquo;s top three and starts again each month (Pacific time).
        </p>
        <Switch feature={rank} />
        <ActionForm action={saveRankSettingsAction} className="form-card">
          <div className="field">
            <label htmlFor="rankBasis">Ranks are earned by</label>
            <select id="rankBasis" name="rankBasis" defaultValue={settings.rankBasis}>
              <option value="points">points earned (spending does not demote)</option>
              <option value="hours">hours watched</option>
            </select>
          </div>
          <Lines
            name="ranks"
            label="Ranks"
            hint="One per line, name:threshold. Watched hours are counted from this version on."
            value={settings.ranks}
          />
          <button type="submit" className="btn primary">
            Save
          </button>
        </ActionForm>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>this month</th>
                <th>platform</th>
                <th>points</th>
                <th>hours</th>
              </tr>
            </thead>
            <tbody>
              {leaders.map((l) => (
                <tr key={`${l.platform}:${l.userId}`}>
                  <td>{l.username}</td>
                  <td className="mono">{l.platform}</td>
                  <td className="num mono">{l.points}</td>
                  <td className="num mono">{(l.minutes / 60).toFixed(1)}</td>
                </tr>
              ))}
              {leaders.length === 0 ? (
                <tr>
                  <td colSpan={4} className="empty-note">
                    Nothing earned yet this month.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section" id="walkons">
        <div className="section-head">
          <h2>{walkon.label}</h2>
        </div>
        <p className="hint">
          A sound, picture or greeting the first time a chosen viewer chats in a stream. Pick
          someone Croft has seen chat. Upload files on the <Link href="/overlays">Overlays</Link>{' '}
          page; a sound stops when the card leaves.
        </p>
        <Switch feature={walkon} />
        <ActionForm action={saveWalkonAction} className="form-card">
          <div className="field">
            <label htmlFor="walkon-user">Viewer (display name)</label>
            <input id="walkon-user" name="viewer" list="seen-viewers" maxLength={300} required />
            <datalist id="seen-viewers">
              {seen.map((v) => (
                <option key={v.id} value={seenViewerLabel(v)} />
              ))}
            </datalist>
          </div>
          {walkonError ? (
            <div className="callout danger" role="alert">
              <div>{walkonError}</div>
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="walkon-greeting">Greeting</label>
            <input id="walkon-greeting" name="greeting" maxLength={200} />
          </div>
          <div className="field-row">
            {(['sound', 'image'] as const).map((kind) => (
              <div className="field" key={kind}>
                <label htmlFor={`walkon-${kind}`}>{kind}</label>
                <select id={`walkon-${kind}`} name={`${kind}File`} defaultValue="">
                  <option value="">none</option>
                  {assets
                    .filter((a) => a.kind === kind)
                    .map((a) => (
                      <option key={a.id} value={a.fileName}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </div>
            ))}
          </div>
          <div className="field">
            <label htmlFor="walkon-chat">Also send the greeting to chat</label>
            <input id="walkon-chat" name="sayInChat" type="checkbox" className="checkbox-toggle" />
          </div>
          <button type="submit" className="btn primary">
            Save walk-on
          </button>
        </ActionForm>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>viewer</th>
                <th>platform</th>
                <th>greeting</th>
                <th>sound</th>
                <th>picture</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {walkons.map((w) => (
                <tr key={w.id}>
                  <td>{w.displayName}</td>
                  <td className="mono">{w.platform}</td>
                  <td>{w.greeting || '—'}</td>
                  <td>{assetName(w.soundFile)}</td>
                  <td>{assetName(w.imageFile)}</td>
                  <td>
                    <ActionForm action={testWalkonAction.bind(null, w.id)}>
                      <button type="submit" className="btn secondary">
                        Test
                      </button>
                    </ActionForm>
                    <ActionForm action={deleteWalkonAction.bind(null, w.id)}>
                      <button type="submit" className="btn danger">
                        Remove
                      </button>
                    </ActionForm>
                  </td>
                </tr>
              ))}
              {walkons.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-note">
                    No walk-ons yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Hidden viewers</h2>
        </div>
        <ActionForm action={saveHiddenViewersAction} className="form-card">
          <Lines
            name="hiddenUsers"
            label="Never shown on screen"
            hint="One user name per line: bots and blocked viewers. Names and messages that trip an auto-moderation word rule are hidden too."
            value={settings.hiddenUsers}
          />
          <button type="submit" className="btn primary">
            Save
          </button>
        </ActionForm>
      </div>
    </>
  );
}
