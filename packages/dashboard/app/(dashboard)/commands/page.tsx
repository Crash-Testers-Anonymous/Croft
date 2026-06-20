import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { updateActionDescription } from '@/lib/actions-core';
import { CoreApiError, core } from '@/lib/core';

interface CommandInfo {
  actionId: number;
  actionName: string;
  description: string | null;
  enabled: boolean;
  command: string | null;
  isRegex: boolean;
  isComplex: boolean;
  rawPatterns: string[];
  cooldownMs: number;
  cooldownScope: string;
  userLevel: string | null;
}

function commandLabel(cmd: CommandInfo): string {
  if (cmd.command) return `!${cmd.command}`;
  if (cmd.isRegex) return `regex: ${cmd.rawPatterns[0] ?? ''}`;
  if (cmd.isComplex) return `multiple: ${cmd.rawPatterns.map((p) => `!${p}`).join(', ')}`;
  return '(no command filter — fires on any command)';
}

function formatCooldown(ms: number, scope: string): string {
  if (!ms) return '—';
  const seconds = Math.round(ms / 1000);
  return `${seconds}s (${scope})`;
}

// This page is a list/view + description-editing surface over what already exists via the
// normal Actions flow — not a new action-creation flow. A streamer sets up a chat.help action
// (trigger = chat.command "help", step = chat.help) themselves via the Actions page; this page
// doesn't create that for them.
export default async function CommandsPage() {
  let commands: CommandInfo[] = [];
  let error: string | null = null;
  try {
    commands = await core.get<CommandInfo[]>('/commands');
  } catch (err) {
    error =
      err instanceof CoreApiError
        ? `Core returned ${err.status}: ${err.message}`
        : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Commands</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Derived from your actions — any action whose trigger fires on <code>chat.command</code>{' '}
          shows up here. Add or edit the trigger/steps from the <Link href="/actions">Actions</Link>{' '}
          page; descriptions can be edited inline below.
        </p>

        {error ? (
          <div className="callout danger">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <div>
              <b>{error}</b> Commands are derived in the core service — start it to see your list.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>All commands</h2>
            <span className="meta">{commands.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>command</th>
                  <th>action</th>
                  <th>description</th>
                  <th>cooldown</th>
                  <th>permission</th>
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                {commands.map((cmd) => (
                  <tr key={cmd.actionId}>
                    <td className="mono">{commandLabel(cmd)}</td>
                    <td>
                      <Link href={`/actions/${cmd.actionId}`} style={{ fontWeight: 650 }}>
                        {cmd.actionName}
                      </Link>
                    </td>
                    <td>
                      <ActionForm
                        action={updateActionDescription.bind(null, cmd.actionId)}
                        style={{ display: 'flex', gap: 6, alignItems: 'center' }}
                      >
                        <input
                          name="description"
                          defaultValue={cmd.description ?? ''}
                          placeholder="What does this do?"
                          style={{ minWidth: 220 }}
                        />
                        <button type="submit" className="btn" style={{ padding: '4px 10px' }}>
                          Save
                        </button>
                      </ActionForm>
                    </td>
                    <td className="mono">{formatCooldown(cmd.cooldownMs, cmd.cooldownScope)}</td>
                    <td>{cmd.userLevel ?? 'everyone'}</td>
                    <td>{cmd.enabled ? 'enabled' : 'disabled'}</td>
                  </tr>
                ))}
                {commands.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No chat commands yet — add a chat.command trigger to an action on the{' '}
                      <Link href="/actions">Actions</Link> page.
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
