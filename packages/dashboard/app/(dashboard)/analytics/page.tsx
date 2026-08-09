import { schema } from '@streamtool/db';
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { LocalTime } from '@/components/LocalTime';
import { db } from '@/lib/db';

async function loadRecap(sessionId: number) {
  const [session] = await db()
    .select()
    .from(schema.streamSessions)
    .where(eq(schema.streamSessions.id, sessionId));
  if (!session) return null;

  const start = session.startedAt;
  const end = session.endedAt ?? new Date();
  const inRange = and(gte(schema.events.createdAt, start), lte(schema.events.createdAt, end));

  const counts = await db()
    .select({ type: schema.events.type, count: sql<number>`count(*)`.mapWith(Number) })
    .from(schema.events)
    .where(inRange)
    .groupBy(schema.events.type);
  const countByType = new Map(counts.map((c) => [c.type, c.count]));

  const [bitsRow] = await db()
    .select({
      total: sql<number>`coalesce(sum((${schema.events.data}->>'bits')::numeric), 0)`.mapWith(
        Number,
      ),
    })
    .from(schema.events)
    .where(and(inRange, eq(schema.events.type, 'cheer')));

  const [superchatRow] = await db()
    .select({
      total: sql<number>`coalesce(sum((${schema.events.data}->>'amount')::numeric), 0)`.mapWith(
        Number,
      ),
    })
    .from(schema.events)
    .where(and(inRange, eq(schema.events.type, 'superchat')));

  const [avgViewersRow] = await db()
    .select({
      avg: sql<number>`coalesce(avg((${schema.events.data}->>'count')::numeric), 0)`.mapWith(
        Number,
      ),
    })
    .from(schema.events)
    .where(and(inRange, eq(schema.events.type, 'viewer.count')));

  const topChatters = await db()
    .select({
      username: schema.chatMessages.username,
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.sessionId, sessionId))
    .groupBy(schema.chatMessages.username)
    .orderBy(desc(sql`count(*)`))
    .limit(10);

  return {
    session,
    newFollows: countByType.get('follow') ?? 0,
    newSubs: (countByType.get('subscribe') ?? 0) + (countByType.get('subscribe.gift') ?? 0),
    giftedSubs: countByType.get('subscribe.gift') ?? 0,
    gifts: countByType.get('gift') ?? 0,
    bits: bitsRow?.total ?? 0,
    superchats: superchatRow?.total ?? 0,
    avgViewers: Math.round(avgViewersRow?.avg ?? 0),
    topChatters,
  };
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string }>;
}) {
  const { session: sessionParam } = await searchParams;
  let sessions: (typeof schema.streamSessions.$inferSelect)[] = [];
  let error: string | null = null;
  try {
    sessions = await db()
      .select()
      .from(schema.streamSessions)
      .orderBy(desc(schema.streamSessions.startedAt))
      .limit(50);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  const selectedId = sessionParam ? Number(sessionParam) : sessions[0]?.id;
  const recap = selectedId && !error ? await loadRecap(selectedId) : null;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Analytics / Recap</h1>
        </div>
        <div className="topbar-spacer" />
        <form style={{ display: 'flex', gap: 8 }}>
          <select name="session" defaultValue={selectedId ?? ''}>
            {sessions.map((s) => (
              <option value={s.id} key={s.id}>
                {s.platform} · <LocalTime value={s.startedAt} />
                {s.endedAt ? '' : ' (live)'}
              </option>
            ))}
          </select>
          <button type="submit" className="btn">
            Go
          </button>
        </form>
      </div>
      <div className="page">
        <p className="page-intro">
          A reporting view over what&apos;s already being logged — no new data collection, just a
          recap of a past session.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        {!error && sessions.length === 0 ? (
          <div className="empty-note">No stream sessions logged yet.</div>
        ) : null}

        {recap ? (
          <>
            <div className="stats">
              <div className="stat">
                <div className="label">New subs</div>
                <div className="value mono">{recap.newSubs}</div>
              </div>
              <div className="stat">
                <div className="label">New follows</div>
                <div className="value mono">{recap.newFollows}</div>
              </div>
              <div className="stat">
                <div className="label">Bits</div>
                <div className="value mono">{recap.bits.toLocaleString()}</div>
              </div>
              <div className="stat">
                <div className="label">Superchats</div>
                <div className="value mono">${recap.superchats.toLocaleString()}</div>
              </div>
              <div className="stat">
                <div className="label">Gifted subs / gifts</div>
                <div className="value mono">
                  {recap.giftedSubs} / {recap.gifts}
                </div>
              </div>
              <div className="stat">
                <div className="label">Peak / avg viewers</div>
                <div className="value mono">
                  {recap.session.peakViewers ?? 0}{' '}
                  <span style={{ color: 'var(--text-faint)', fontSize: 14 }}>
                    / {recap.avgViewers}
                  </span>
                </div>
              </div>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Top chatters</h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>viewer</th>
                      <th>messages</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recap.topChatters.map((c) => (
                      <tr key={c.username}>
                        <td>{c.username}</td>
                        <td className="num mono">{c.count}</td>
                      </tr>
                    ))}
                    {recap.topChatters.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="empty-note">
                          No chat logged for this session (chat logging may be disabled).
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
