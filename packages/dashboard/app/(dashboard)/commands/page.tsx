import { STARTER_COMMANDS } from '@streamtool/shared';
import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import {
  createSimpleReplyCommand,
  createStarterCommand,
  linkCommandToAction,
  saveChatCommandTrigger,
  toggleAction,
  updateActionDescription,
} from '@/lib/actions-core';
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
  platforms: string[] | null;
}

interface ActionRow {
  id: number;
  name: string;
  enabled: boolean;
  description: string | null;
}

const PLATFORMS = ['twitch', 'youtube', 'tiktok'] as const;

function commandLabel(cmd: CommandInfo): string {
  if (cmd.command) return `!${cmd.command}`;
  if (cmd.isRegex) return `regex: ${cmd.rawPatterns[0] ?? ''}`;
  if (cmd.isComplex) return `multiple: ${cmd.rawPatterns.map((p) => `!${p}`).join(', ')}`;
  return '(no command filter — fires on any command)';
}

/** "5s / global" / "10s / per-user" / "—" — checked packages/shared/src/format-duration.ts's
 * formatDuration first, but it rounds anything under a minute down to "less than a minute" (its
 * only callers are !uptime/!followage, which never care about sub-minute precision) — useless
 * for a cooldown field where every real value here is well under 60s, so this keeps the
 * seconds-precision format the old Advanced-commands table already used instead. */
function cooldownLabel(cmd: CommandInfo): string {
  if (!cmd.cooldownMs) return '—';
  return `${Math.round(cmd.cooldownMs / 1000)}s / ${cmd.cooldownScope}`;
}

// This page manages the "one action, one chat.command trigger" shape directly — everything
// under Simple commands below round-trips through saveChatCommandTrigger, the same function the
// Action detail page's own Quick Setup form uses, so an edit made here and one made there never
// disagree about what shape the trigger ends up in. Regex/complex/unnamed triggers (Advanced
// commands below) still need the full condition-tree editor on the Action page — this page
// intentionally doesn't try to build inline controls for those.
export default async function CommandsPage() {
  let commands: CommandInfo[] = [];
  let actions: ActionRow[] = [];
  let error: string | null = null;
  try {
    [commands, actions] = await Promise.all([
      core.get<CommandInfo[]>('/commands'),
      core.get<ActionRow[]>('/actions'),
    ]);
  } catch (err) {
    error =
      err instanceof CoreApiError
        ? `Core returned ${err.status}: ${err.message}`
        : 'Could not reach the core service.';
  }

  const simple = commands.filter((c) => c.command !== null);
  const advanced = commands.filter((c) => c.command === null);
  const usedCommandNames = new Set(commands.map((c) => c.command).filter(Boolean));
  const availableStarters = Object.entries(STARTER_COMMANDS).filter(
    ([, preset]) => !usedCommandNames.has(preset.command),
  );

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
          A command is either a plain chat reply or wired to an action&apos;s full step chain —
          create, enable/disable, retarget the platform, and set cooldowns right here. For anything
          more than a single command match (multiple patterns, OR conditions), edit the condition
          tree on the action itself instead.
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
            <h2>New command</h2>
          </div>
          <div className="grid">
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Plain chat reply
              </div>
              <ActionForm action={createSimpleReplyCommand}>
                <CommandFields />
                <div className="field">
                  <label htmlFor="reply">Reply</label>
                  <input
                    id="reply"
                    name="reply"
                    required
                    placeholder="Twitter: @streamer | Discord: discord.gg/example"
                  />
                </div>
                <button type="submit" className="btn primary">
                  Create command
                </button>
              </ActionForm>
            </div>

            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Link to an existing action
              </div>
              {actions.length === 0 ? (
                <p className="hint">
                  No actions exist yet — create one on the <Link href="/actions">Actions</Link> page
                  first, or use "Plain chat reply" instead.
                </p>
              ) : (
                <ActionForm action={linkCommandToAction}>
                  <div className="field">
                    <label htmlFor="actionId">Action</label>
                    <select id="actionId" name="actionId" required defaultValue="">
                      <option value="" disabled>
                        Choose an action…
                      </option>
                      {actions.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <div className="hint">
                      Overwrites that action&apos;s trigger — its steps run unchanged.
                    </div>
                  </div>
                  <CommandFields />
                  <button type="submit" className="btn primary">
                    Link command
                  </button>
                </ActionForm>
              )}
            </div>
          </div>
        </div>

        {availableStarters.length > 0 ? (
          <div className="section">
            <div className="section-head">
              <h2>Starter commands</h2>
              <span className="meta">
                built-in — one click, edit afterward like any other command
              </span>
            </div>
            <div className="grid">
              {availableStarters.map(([key, preset]) => (
                <ActionForm action={createStarterCommand.bind(null, key)} key={key}>
                  <div className="form-card" style={{ maxWidth: 'none' }}>
                    <div className="card-name mono">!{preset.command}</div>
                    <div className="card-desc" style={{ margin: '4px 0 10px' }}>
                      {preset.label.split(' — ')[1]}
                    </div>
                    <button type="submit" className="btn">
                      Add
                    </button>
                  </div>
                </ActionForm>
              ))}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Simple commands</h2>
            <span className="meta">{simple.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>command</th>
                  <th>description</th>
                  <th>enabled</th>
                  <th>platform</th>
                  <th>cooldown</th>
                  <th>permission</th>
                  <th>connected action</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {simple.map((cmd) => (
                  <tr key={cmd.actionId}>
                    <td className="mono">{commandLabel(cmd)}</td>
                    <td>
                      <ActionForm
                        action={updateActionDescription.bind(null, cmd.actionId)}
                        style={{ display: 'flex', gap: 6, alignItems: 'center' }}
                      >
                        <input
                          name="description"
                          defaultValue={cmd.description ?? ''}
                          placeholder="What does this do?"
                          style={{ flex: 1, minWidth: 160 }}
                        />
                        <button type="submit" className="link-btn">
                          Save
                        </button>
                      </ActionForm>
                    </td>
                    <td>
                      <Toggle
                        id={cmd.actionId}
                        defaultOn={cmd.enabled}
                        action={toggleAction}
                        label={`Toggle !${cmd.command}`}
                      />
                    </td>
                    <td className="mono">
                      {cmd.platforms && cmd.platforms.length > 0 ? cmd.platforms.join(', ') : 'all'}
                    </td>
                    <td className="mono">{cooldownLabel(cmd)}</td>
                    <td>{cmd.userLevel ?? 'everyone'}</td>
                    <td>
                      <Link href={`/actions/${cmd.actionId}`} style={{ fontWeight: 650 }}>
                        {cmd.actionName}
                      </Link>
                    </td>
                    <td>
                      <details>
                        <summary className="link-btn" style={{ cursor: 'pointer' }}>
                          Edit
                        </summary>
                        <ActionForm
                          action={saveChatCommandTrigger.bind(null, cmd.actionId)}
                          style={{ marginTop: 10, minWidth: 320 }}
                        >
                          <CommandFields cmd={cmd} />
                          <button type="submit" className="btn" style={{ marginTop: 4 }}>
                            Save
                          </button>
                        </ActionForm>
                      </details>
                    </td>
                  </tr>
                ))}
                {simple.length === 0 && !error ? (
                  <tr>
                    <td colSpan={8} className="empty-note">
                      No simple commands yet — create one above.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Advanced commands</h2>
            <span className="meta">
              regex/multi-pattern triggers — edit the condition tree on the action itself
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>trigger</th>
                  <th>action</th>
                  <th>cooldown</th>
                  <th>permission</th>
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                {advanced.map((cmd) => (
                  <tr key={cmd.actionId}>
                    <td className="mono">{commandLabel(cmd)}</td>
                    <td>
                      <Link href={`/actions/${cmd.actionId}`} style={{ fontWeight: 650 }}>
                        {cmd.actionName}
                      </Link>
                    </td>
                    <td className="mono">{cooldownLabel(cmd)}</td>
                    <td>{cmd.userLevel ?? 'everyone'}</td>
                    <td>{cmd.enabled ? 'enabled' : 'disabled'}</td>
                  </tr>
                ))}
                {advanced.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      None — every chat.command trigger you have resolves to a single command name.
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

/** Shared field set for both "new command" forms and each simple command's inline edit form.
 * `cmd` prefills current values for the edit case; omitted for the create case. */
function CommandFields({ cmd }: { cmd?: CommandInfo }) {
  return (
    <>
      <div className="field-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor={cmd ? `command_${cmd.actionId}` : 'command'}>Command name</label>
          <input
            id={cmd ? `command_${cmd.actionId}` : 'command'}
            name="command"
            placeholder="discord"
            defaultValue={cmd?.command ?? ''}
            required
          />
        </div>
        <div className="field">
          <label htmlFor={cmd ? `minLevel_${cmd.actionId}` : 'minLevel'}>Permission</label>
          <select
            id={cmd ? `minLevel_${cmd.actionId}` : 'minLevel'}
            name="minLevel"
            defaultValue={cmd?.userLevel ?? 'everyone'}
          >
            <option value="everyone">everyone</option>
            <option value="follower">follower</option>
            <option value="subscriber">subscriber</option>
            <option value="vip">vip</option>
            <option value="moderator">moderator</option>
            <option value="broadcaster">broadcaster</option>
          </select>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={cmd ? `cooldownMs_${cmd.actionId}` : 'cooldownMs'}>Cooldown (ms)</label>
          <input
            id={cmd ? `cooldownMs_${cmd.actionId}` : 'cooldownMs'}
            name="cooldownMs"
            type="number"
            min={0}
            defaultValue={cmd?.cooldownMs ?? 0}
          />
        </div>
        <div className="field">
          <label htmlFor={cmd ? `cooldownScope_${cmd.actionId}` : 'cooldownScope'}>
            Cooldown scope
          </label>
          <select
            id={cmd ? `cooldownScope_${cmd.actionId}` : 'cooldownScope'}
            name="cooldownScope"
            defaultValue={cmd?.cooldownScope ?? 'global'}
          >
            <option value="global">global</option>
            <option value="per-user">per-user</option>
          </select>
        </div>
      </div>
      <div className="field">
        <span className="label" style={{ display: 'block', marginBottom: 6 }}>
          Platforms
        </span>
        <div style={{ display: 'flex', gap: 14 }}>
          {PLATFORMS.map((p) => (
            <label
              key={p}
              style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}
            >
              <input
                type="checkbox"
                name="platforms"
                value={p}
                defaultChecked={cmd ? (cmd.platforms?.includes(p) ?? true) : true}
              />
              {p}
            </label>
          ))}
        </div>
        <div className="hint">All checked (or none) means no restriction — fires everywhere.</div>
      </div>
    </>
  );
}
