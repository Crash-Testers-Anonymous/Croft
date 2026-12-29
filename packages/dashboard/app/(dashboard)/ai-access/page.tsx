import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ResultForm } from '@/components/ResultForm';
import { getCurrentUserRole } from '@/lib/authz';
import { mcpAccess } from '@/lib/mcp-access';
import { newMcpToken, removeMcpToken } from '@/lib/mcp-actions';

export default async function AiAccessPage() {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner') redirect('/');
  const access = await mcpAccess();
  const host = (await headers()).get('host') ?? 'localhost:3000';
  const base = process.env.DASHBOARD_PUBLIC_URL?.trim().replace(/\/+$/, '') || `http://${host}`;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / system</div>
          <h1>AI Access</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Lets an AI assistant look at your Croft, and set things up if you allow it. It connects
          over MCP, with a token. Whoever has the token has this access, so treat it like a
          password. Tokens and passwords of Croft itself are never shown to an assistant.
        </p>
        <div className="section">
          <div className="section-head">
            <h2>Token</h2>
            <span className="meta">
              {access ? (access.readOnly ? 'set, can only read' : 'set, can change things') : 'off'}
            </span>
          </div>
          <div className="form-card" style={{ maxWidth: 640 }}>
            <ResultForm action={newMcpToken}>
              <div className="field">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input type="checkbox" className="checkbox-toggle" name="changes" /> May also
                  change things
                </label>
                <div className="hint">
                  That includes running actions, sending chat messages and deleting. Off: it can
                  only read.
                </div>
              </div>
              <button type="submit" className="btn primary">
                {access ? 'New token, the old one stops working' : 'Make a token'}
              </button>
            </ResultForm>
            {access ? (
              <ResultForm action={removeMcpToken}>
                <button type="submit" className="link-btn" style={{ marginTop: 10 }}>
                  Remove
                </button>
              </ResultForm>
            ) : null}
          </div>
        </div>
        <div className="section">
          <div className="section-head">
            <h2>Connect</h2>
          </div>
          <p>In Claude Code:</p>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>
            {`claude mcp add --transport http croft ${base}/api/mcp --header "Authorization: Bearer <token>"`}
          </pre>
          <p>
            In another program: address <code>{base}/api/mcp</code>, type <code>http</code>, header{' '}
            <code>Authorization: Bearer &lt;token&gt;</code>.
          </p>
        </div>
      </div>
    </>
  );
}
