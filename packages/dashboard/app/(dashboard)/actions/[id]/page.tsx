import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { StepBuilder } from '@/components/StepBuilder';
import {
  addStep,
  deleteAction,
  renameAction,
  saveChatCommandTrigger,
  saveSteps,
  saveTrigger,
  updateActionDescription,
} from '@/lib/actions-core';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { saveQueue } from '@/lib/run-actions';
import { TestFireButton } from './TestFireButton';

interface ActionRow {
  id: number;
  name: string;
  enabled: boolean;
  description: string | null;
}
interface TriggerRow {
  triggerType: 'event' | 'timer';
  conditionTree: Record<string, unknown> | null;
  cooldownMs: number;
  cooldownScope: 'global' | 'per-user';
  channelPointCost: number | null;
  scheduled: { intervalMs: number | null; cronExpr: string | null } | null;
}
interface StepRow {
  id: number;
  stepType: string;
  params: Record<string, unknown>;
}
interface StepManifest {
  name: string;
  type: string;
}

export default async function ActionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: idParam } = await params;
  const id = Number(idParam);

  let action: ActionRow | null = null;
  let trigger: TriggerRow | null = null;
  let steps: StepRow[] = [];
  let manifests: StepManifest[] = [];
  let error: string | null = null;
  let queue: string | null = null;
  let allActions: ActionRow[] = [];
  const user = await getCurrentUserRole();

  try {
    [action, trigger, steps, manifests] = await Promise.all([
      core.get<ActionRow>(`/actions/${id}`),
      core.get<TriggerRow | null>(`/actions/${id}/trigger`),
      core.get<StepRow[]>(`/actions/${id}/steps`),
      core.get<StepManifest[]>('/action-steps'),
    ]);
    [{ queue }, allActions] = await Promise.all([
      core.get<{ queue: string | null }>(`/actions/${id}/queue`),
      core.get<ActionRow[]>('/actions'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  if (!error && !action) notFound();

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation / actions</div>
          <h1>{action?.name ?? `Action #${id}`}</h1>
        </div>
        <div className="topbar-spacer" />
        {action ? <TestFireButton id={id} /> : null}
      </div>
      <div className="page">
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
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        {action ? (
          <>
            <div className="section">
              <div className="section-head">
                <h2>Name</h2>
              </div>
              <ActionForm
                action={renameAction.bind(null, id)}
                className="form-card"
                style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
              >
                <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                  <input name="name" defaultValue={action.name} required />
                </div>
                <button type="submit" className="btn">
                  Save
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Description</h2>
                <span className="meta">shown on the Commands page — plain text only</span>
              </div>
              <ActionForm
                action={updateActionDescription.bind(null, id)}
                className="form-card"
                style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
              >
                <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                  <input
                    name="description"
                    defaultValue={action.description ?? ''}
                    placeholder="What does this command/action do?"
                  />
                </div>
                <button type="submit" className="btn">
                  Save
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Quick setup: chat command</h2>
                <span className="meta">the common case — replies to !command in chat</span>
              </div>
              <ActionForm action={saveChatCommandTrigger.bind(null, id)} className="form-card">
                <div className="field-row">
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="command">Command name</label>
                    <input id="command" name="command" placeholder="discord" required />
                    <div className="hint">Without the leading !, e.g. &quot;discord&quot;.</div>
                  </div>
                  <div className="field">
                    <label htmlFor="minLevel">Minimum permission</label>
                    <select id="minLevel" name="minLevel" defaultValue="everyone">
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
                    <label htmlFor="qCooldownMs">Cooldown (ms)</label>
                    <input
                      id="qCooldownMs"
                      name="cooldownMs"
                      type="number"
                      min={0}
                      defaultValue={0}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="qCooldownScope">Cooldown scope</label>
                    <select id="qCooldownScope" name="cooldownScope" defaultValue="global">
                      <option value="global">global</option>
                      <option value="per-user">per-user</option>
                    </select>
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Set as chat command
                </button>
                <div className="hint" style={{ marginTop: 8 }}>
                  Overwrites this action&apos;s trigger below — for anything more than a plain
                  command match (multiple event types, OR conditions), edit the condition tree
                  directly in the Trigger section instead.
                </div>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Trigger</h2>
                <span className="meta">
                  event-based or scheduled/timer, with nested AND/OR conditions — advanced/manual
                  editing, see Quick setup above for a plain chat command
                </span>
              </div>
              <ActionForm action={saveTrigger.bind(null, id)} className="form-card">
                <div className="field">
                  <label htmlFor="triggerType">Trigger type</label>
                  <select
                    id="triggerType"
                    name="triggerType"
                    defaultValue={trigger?.triggerType ?? 'event'}
                  >
                    <option value="event">event</option>
                    <option value="timer">scheduled / timer</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="conditionTree">Condition tree (JSON, event triggers)</label>
                  <textarea
                    id="conditionTree"
                    name="conditionTree"
                    rows={5}
                    className="mono"
                    placeholder='{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["chat.command"]}},{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"discord"}}]}'
                    defaultValue={
                      trigger?.conditionTree ? JSON.stringify(trigger.conditionTree, null, 2) : ''
                    }
                  />
                  <div className="hint">
                    Nested AND/OR groups — shape defined by core&apos;s condition evaluator.
                  </div>
                </div>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="cooldownMs">Cooldown (ms)</label>
                    <input
                      id="cooldownMs"
                      name="cooldownMs"
                      type="number"
                      min={0}
                      defaultValue={trigger?.cooldownMs ?? 0}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="cooldownScope">Cooldown scope</label>
                    <select
                      id="cooldownScope"
                      name="cooldownScope"
                      defaultValue={trigger?.cooldownScope ?? 'global'}
                    >
                      <option value="global">global</option>
                      <option value="per-user">per-user</option>
                    </select>
                  </div>
                </div>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="intervalMs">Interval (ms, timer triggers)</label>
                    <input
                      id="intervalMs"
                      name="intervalMs"
                      type="number"
                      min={0}
                      defaultValue={trigger?.scheduled?.intervalMs ?? ''}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="cronExpr">Cron expression (timer triggers)</label>
                    <input
                      id="cronExpr"
                      name="cronExpr"
                      placeholder="0 * * * *"
                      defaultValue={trigger?.scheduled?.cronExpr ?? ''}
                    />
                    <div className="hint">
                      In UTC. For your own time zone:{' '}
                      <code>CRON_TZ=America/Los_Angeles 0 20 * * 5</code>
                    </div>
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Save trigger
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Steps</h2>
                <span className="meta">
                  available types: {manifests.map((m) => m.name).join(', ') || 'none registered'}
                </span>
              </div>
              <ActionForm action={saveSteps.bind(null, id)} className="form-card">
                <div className="field">
                  <label htmlFor="steps">Steps (JSON array, run in order)</label>
                  <textarea
                    // Remounts when the saved steps change, e.g. after "Add step" below.
                    key={JSON.stringify(steps)}
                    id="steps"
                    name="steps"
                    rows={10}
                    className="mono"
                    defaultValue={JSON.stringify(
                      steps.map((s) => ({ stepType: s.stepType, params: s.params })),
                      null,
                      2,
                    )}
                  />
                  <div className="hint">
                    Each entry: {'{ "stepType": "chat.send", "params": { "message": "..." } }'}
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Save steps
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Add a step</h2>
                <span className="meta">appended after the steps above</span>
              </div>
              <StepBuilder
                action={addStep.bind(null, id)}
                actions={allActions.filter((a) => a.id !== id)}
                isOwner={user?.role === 'owner'}
              />
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Queue</h2>
                <span className="meta">actions with the same queue name run one at a time</span>
              </div>
              <ActionForm action={saveQueue.bind(null, id)} className="form-card">
                <div className="field">
                  <label htmlFor="queue">Queue name</label>
                  <input
                    id="queue"
                    name="queue"
                    maxLength={64}
                    placeholder="alerts"
                    defaultValue={queue ?? ''}
                  />
                  <div className="hint">
                    Empty: runs right away. A queue moves on when the action&apos;s last step is
                    done, so end an alert with a delay step as long as the alert shows.
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Save queue
                </button>
              </ActionForm>
            </div>

            <ActionForm action={deleteAction.bind(null, id)}>
              <button type="submit" className="btn danger">
                Delete this action
              </button>
            </ActionForm>
          </>
        ) : null}
      </div>
    </>
  );
}
