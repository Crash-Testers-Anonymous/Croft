import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { createAutomodRule, deleteAutomodRule, toggleAutomodRule } from '@/lib/automod-actions';
import { db } from '@/lib/db';

export default async function AutomodPage() {
  let rules: (typeof schema.automodRules.$inferSelect)[] = [];
  let error: string | null = null;

  try {
    rules = await db().select().from(schema.automodRules).orderBy(schema.automodRules.id);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / moderation</div>
          <h1>Auto-Moderation</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Rules are checked against every chat message from everyone below each rule&apos;s
          exemption level — moderators and the broadcaster are always exempt regardless of what you
          set here. Manage the same rules from chat with{' '}
          <code>!automod add|remove|list|enable|disable</code> (mod-only). This is separate from the
          bare-URL link filter (<code>!permit</code>) and from AI-assisted moderation (configured
          per-persona on the AI Personas page) — all three can run at once. A delete/timeout rule
          warns first for a configurable number of trips (see the Settings page) before the real
          action fires. Note: &quot;emote spam&quot; uses real Twitch emote data when available,
          falling back to a rough approximation on other platforms — see this rule type&apos;s own
          code comment for details.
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
            <h2>New rule</h2>
          </div>
          <ActionForm action={createAutomodRule} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Name">Name</label>
                <input id="f1_Name" name="name" required placeholder="no-slurs" />
              </div>
              <div className="field">
                <label htmlFor="f2_Type">Rule type</label>
                <select id="f2_Type" name="ruleType" defaultValue="word">
                  <option value="word">Forbidden word/phrase</option>
                  <option value="symbol_spam">Symbol spam</option>
                  <option value="color_spam">Color/repeated-character spam</option>
                  <option value="caps_spam">Caps (ALL CAPS) spam</option>
                  <option value="longmessage">Long message</option>
                  <option value="repeated_chars">Repeated character spam</option>
                  <option value="emote_spam">Emote spam</option>
                </select>
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f3_Pattern">Word/phrase (for a word rule)</label>
                <input id="f3_Pattern" name="pattern" placeholder="badword" />
              </div>
              <div className="field">
                <label htmlFor="f4_Threshold">
                  Threshold (for everything except word) — 0–1 fraction for symbol/color/caps spam,
                  a plain count for longmessage (max chars)/repeated_chars (max run
                  length)/emote_spam (max emotes)
                </label>
                <input
                  id="f4_Threshold"
                  name="threshold"
                  type="number"
                  min={0.01}
                  step={0.01}
                  placeholder="0.5"
                />
              </div>
              <div className="field">
                <label htmlFor="f4b_MinLength">
                  Minimum message length (symbol_spam / caps_spam / repeated_chars only — shorter
                  messages skip the rule; default 15)
                </label>
                <input id="f4b_MinLength" name="minLength" type="number" min={1} placeholder="15" />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f5_Action">Action</label>
                <select id="f5_Action" name="action" defaultValue="warn">
                  <option value="warn">Warn only</option>
                  <option value="delete">Delete message</option>
                  <option value="timeout">Delete + timeout</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f6_Timeout">Timeout duration (seconds, if action = timeout)</label>
                <input
                  id="f6_Timeout"
                  name="timeoutSeconds"
                  type="number"
                  min={1}
                  defaultValue={600}
                />
              </div>
              <div className="field">
                <label htmlFor="f7_Exempt">Exempt at level and above</label>
                <select id="f7_Exempt" name="exemptAtLevel" defaultValue="moderator">
                  <option value="everyone">everyone (rule never applies)</option>
                  <option value="follower">follower</option>
                  <option value="subscriber">subscriber</option>
                  <option value="vip">vip</option>
                  <option value="moderator">moderator (default)</option>
                </select>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Add rule
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Rules</h2>
            <span className="meta">
              {rules.filter((r) => r.enabled).length}/{rules.length} enabled
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>type</th>
                  <th>match</th>
                  <th>action</th>
                  <th>exempt at</th>
                  <th>on</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td className="mono">{r.ruleType}</td>
                    <td className="mono">
                      {r.ruleType === 'word'
                        ? r.pattern
                        : r.minLength != null
                          ? `${r.threshold} (min ${r.minLength} chars)`
                          : r.threshold}
                    </td>
                    <td className="mono">
                      {r.action}
                      {r.action === 'timeout' ? ` (${r.timeoutSeconds}s)` : ''}
                    </td>
                    <td className="mono">{r.exemptAtLevel}</td>
                    <td>
                      <Toggle id={r.id} defaultOn={r.enabled} action={toggleAutomodRule} />
                    </td>
                    <td>
                      <ActionForm action={deleteAutomodRule.bind(null, r.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Delete
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {rules.length === 0 && !error ? (
                  <tr>
                    <td colSpan={7} className="empty-note">
                      No automod rules configured.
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
