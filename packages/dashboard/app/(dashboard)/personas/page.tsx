import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { togglePersona } from '@/lib/actions-shared';
import { db } from '@/lib/db';
import { createPersona, deletePersona, updatePersona } from '@/lib/personas-actions';

export default async function PersonasPage() {
  let personas: (typeof schema.personas.$inferSelect)[] = [];
  let error: string | null = null;
  try {
    personas = await db().select().from(schema.personas);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>AI Personas</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Chat-responsive AI characters, each with their own system prompt, model, and cooldown.
          Runs against your Ollama instance.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>New persona</h2>
          </div>
          <ActionForm action={createPersona} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Name">Name</label>
                <input id="f1_Name" name="name" required placeholder="Chatbot Steve" />
              </div>
              <div className="field">
                <label htmlFor="f2_Ollama">Ollama model</label>
                <input id="f2_Ollama" name="ollamaModel" required placeholder="llama3" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="f3_System">System prompt</label>
              <textarea
                id="f3_System"
                name="systemPrompt"
                rows={4}
                required
                placeholder="You are a sarcastic chat bot who..."
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f4_Memory">Memory scope</label>
                <select id="f4_Memory" name="memoryScope" defaultValue="session">
                  <option value="session">session</option>
                  <option value="per-user">per-user</option>
                  <option value="global">global</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f5_Cooldown">Cooldown (ms)</label>
                <input id="f5_Cooldown" name="cooldownMs" type="number" min={0} defaultValue={0} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="f6_Avatar">Avatar URL (optional)</label>
              <input id="f6_Avatar" name="avatarUrl" placeholder="https://..." />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f7_Trigger">Trigger config (JSON)</label>
                <textarea
                  id="f7_Trigger"
                  name="triggerConfig"
                  rows={3}
                  className="mono"
                  placeholder='{"keyword":"@steve"}'
                />
              </div>
              <div className="field">
                <label htmlFor="f8_Mood">Mood modifiers (JSON)</label>
                <textarea
                  id="f8_Mood"
                  name="moodModifiers"
                  rows={3}
                  className="mono"
                  placeholder='{"sarcasm":0.8}'
                />
              </div>
            </div>
            <div className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input id="f9_ModAssist" name="moderationAssist" type="checkbox" />
              <label htmlFor="f9_ModAssist" style={{ marginBottom: 0 }}>
                AI-assisted moderation — run this persona as a chat-message classifier that flags
                rule-breaking messages (see Auto-Moderation page for what happens with a flag). Off
                by default; only enable for a persona you&apos;ve written a real moderation-policy
                system prompt for.
              </label>
            </div>
            <button type="submit" className="btn primary">
              Create
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Personas</h2>
            <span className="meta">
              {personas.filter((p) => p.enabled).length}/{personas.length} enabled
            </span>
          </div>
          <div className="grid">
            {personas.map((p) => (
              <details key={p.id} className={`card ${p.enabled ? '' : 'off'}`}>
                <summary style={{ listStyle: 'none' }}>
                  <div className="card-top">
                    <div className="card-id">
                      <div className="card-icon">
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <circle cx="12" cy="8" r="3.2" />
                          <path d="M5 21c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5" />
                        </svg>
                      </div>
                      <div>
                        <div className="card-name">{p.name}</div>
                        <div className="card-kind">
                          {p.ollamaModel} · {p.memoryScope}
                        </div>
                      </div>
                    </div>
                    <Toggle
                      id={p.id}
                      defaultOn={p.enabled}
                      action={togglePersona}
                      label={`Toggle ${p.name}`}
                    />
                  </div>
                </summary>
                <ActionForm action={updatePersona.bind(null, p.id)} style={{ marginTop: 10 }}>
                  <div className="field">
                    <label htmlFor="f9_System">System prompt</label>
                    <textarea
                      id="f9_System"
                      name="systemPrompt"
                      rows={4}
                      defaultValue={p.systemPrompt}
                    />
                  </div>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="f10_Name">Name</label>
                      <input id="f10_Name" name="name" defaultValue={p.name} />
                    </div>
                    <div className="field">
                      <label htmlFor="f11_Model">Model</label>
                      <input id="f11_Model" name="ollamaModel" defaultValue={p.ollamaModel} />
                    </div>
                  </div>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="f12_Memory">Memory scope</label>
                      <select id="f12_Memory" name="memoryScope" defaultValue={p.memoryScope}>
                        <option value="session">session</option>
                        <option value="per-user">per-user</option>
                        <option value="global">global</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="f13_Cooldown">Cooldown (ms)</label>
                      <input
                        id="f13_Cooldown"
                        name="cooldownMs"
                        type="number"
                        defaultValue={p.cooldownMs}
                      />
                    </div>
                  </div>
                  <input type="hidden" name="avatarUrl" defaultValue={p.avatarUrl ?? ''} />
                  <div className="field">
                    <label htmlFor="f14_Trigger">Trigger config (JSON)</label>
                    <textarea
                      id="f14_Trigger"
                      name="triggerConfig"
                      rows={2}
                      className="mono"
                      defaultValue={JSON.stringify(p.triggerConfig ?? {})}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="f15_Mood">Mood modifiers (JSON)</label>
                    <textarea
                      id="f15_Mood"
                      name="moodModifiers"
                      rows={2}
                      className="mono"
                      defaultValue={JSON.stringify(p.moodModifiers ?? {})}
                    />
                  </div>
                  <div className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      id={`f16_ModAssist_${p.id}`}
                      name="moderationAssist"
                      type="checkbox"
                      defaultChecked={
                        (p.triggerConfig as { moderationAssist?: boolean } | null)
                          ?.moderationAssist === true
                      }
                    />
                    <label htmlFor={`f16_ModAssist_${p.id}`} style={{ marginBottom: 0 }}>
                      AI-assisted moderation (flags rule-breaking chat messages)
                    </label>
                  </div>
                  <button type="submit" className="btn">
                    Save
                  </button>
                </ActionForm>
                <ActionForm action={deletePersona.bind(null, p.id)} style={{ marginTop: 8 }}>
                  <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                    Delete
                  </button>
                </ActionForm>
              </details>
            ))}
            {personas.length === 0 && !error ? (
              <div className="empty-note">No personas yet — create one above.</div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}
