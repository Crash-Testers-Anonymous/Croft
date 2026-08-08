import { schema } from '@streamtool/db';
import { desc, eq } from 'drizzle-orm';
import { LocalTime } from '@/components/LocalTime';
import { db } from '@/lib/db';

export default async function ChatLogPage({
  searchParams,
}: {
  searchParams: Promise<{ platform?: string }>;
}) {
  const { platform } = await searchParams;
  let messages: (typeof schema.chatMessages.$inferSelect)[] = [];
  let error: string | null = null;
  try {
    const query = db()
      .select()
      .from(schema.chatMessages)
      .orderBy(desc(schema.chatMessages.timestamp))
      .limit(200);
    messages = platform
      ? await query.where(eq(schema.chatMessages.platform, platform))
      : await query;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Chat Log</h1>
        </div>
        <div className="topbar-spacer" />
        <form style={{ display: 'flex', gap: 8 }}>
          <select name="platform" defaultValue={platform ?? ''}>
            <option value="">all platforms</option>
            <option value="twitch">twitch</option>
            <option value="youtube">youtube</option>
            <option value="tiktok">tiktok</option>
          </select>
          <button type="submit" className="btn">
            Filter
          </button>
        </form>
      </div>
      <div className="page">
        <p className="page-intro">
          Opt-in chat history — enable logging on the Settings page. Showing the most recent 200
          messages{platform ? ` on ${platform}` : ''}.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>when</th>
                <th>platform</th>
                <th>user</th>
                <th>message</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((m) => (
                <tr key={m.id}>
                  <td className="mono">
                    <LocalTime value={m.timestamp} />
                  </td>
                  <td className="mono">{m.platform}</td>
                  <td>{m.displayName ?? m.username}</td>
                  <td>{m.content}</td>
                </tr>
              ))}
              {messages.length === 0 && !error ? (
                <tr>
                  <td colSpan={4} className="empty-note">
                    No chat messages logged yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
