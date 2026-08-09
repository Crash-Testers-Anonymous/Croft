import { schema } from '@streamtool/db';
import { desc } from 'drizzle-orm';
import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { Toggle } from '@/components/Toggle';
import { toggleRewardItem } from '@/lib/actions-shared';
import { core } from '@/lib/core';
import { db } from '@/lib/db';
import { createRewardItem, deleteRewardItem, markRedemption } from '@/lib/rewards-actions';

export default async function RewardsPage() {
  let items: (typeof schema.redemptionStoreItems.$inferSelect)[] = [];
  let recent: (typeof schema.redemptionLog.$inferSelect)[] = [];
  let error: string | null = null;
  let actions: { id: number; name: string }[] = [];

  try {
    [items, recent] = await Promise.all([
      db().select().from(schema.redemptionStoreItems),
      db()
        .select()
        .from(schema.redemptionLog)
        .orderBy(desc(schema.redemptionLog.redeemedAt))
        .limit(20),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }
  try {
    actions = await core.get('/actions');
  } catch {
    // Action linking is optional — leave the picker empty if core is unreachable.
  }

  const nameById = new Map(items.map((i) => [i.id, i.name]));

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Rewards Store</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Point redemptions viewers can claim with their loyalty balance. Fulfillment is either
          manual (you mark it done) or wired straight into an action.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Database unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>New item</h2>
          </div>
          <ActionForm action={createRewardItem} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Name">Name</label>
                <input id="f1_Name" name="name" required placeholder="Pick the next game" />
              </div>
              <div className="field">
                <label htmlFor="f2_Cost">Cost (points)</label>
                <input id="f2_Cost" name="cost" type="number" min={1} required />
              </div>
            </div>
            <div className="field">
              <label htmlFor="f3_Description">Description</label>
              <input
                id="f3_Description"
                name="description"
                placeholder="You decide what's up next"
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f4_Fulfillment">Fulfillment</label>
                <select id="f4_Fulfillment" name="fulfillmentType" defaultValue="manual">
                  <option value="manual">manual</option>
                  <option value="action_trigger">linked action</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f5_Linked">Linked action (optional)</label>
                <select id="f5_Linked" name="linkedActionId" defaultValue="">
                  <option value="">none</option>
                  {actions.map((a) => (
                    <option value={a.id} key={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Create
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Store items</h2>
            <span className="meta">
              {items.filter((i) => i.enabled).length}/{items.length} enabled
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>item</th>
                  <th>cost</th>
                  <th>fulfillment</th>
                  <th />
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <b>{i.name}</b>
                      {i.description ? <div className="card-kind">{i.description}</div> : null}
                    </td>
                    <td className="num mono">{i.cost}</td>
                    <td className="mono">
                      {i.fulfillmentType === 'action_trigger'
                        ? `→ action: ${i.linkedActionId ? (nameById.get(i.linkedActionId) ?? i.linkedActionId) : '—'}`
                        : 'manual'}
                    </td>
                    <td>
                      <ActionForm action={deleteRewardItem.bind(null, i.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                    <td>
                      <Toggle
                        id={i.id}
                        defaultOn={i.enabled}
                        action={toggleRewardItem}
                        label={`Toggle ${i.name}`}
                      />
                    </td>
                  </tr>
                ))}
                {items.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      No store items yet — create one above.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Recent redemptions</h2>
            <span className="meta">live from redemption_log</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>viewer</th>
                  <th>item</th>
                  <th>platform</th>
                  <th>when</th>
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={r.id}>
                    <td>{r.username}</td>
                    <td>{nameById.get(r.itemId) ?? `#${r.itemId}`}</td>
                    <td className="mono">{r.platform}</td>
                    <td className="mono">
                      <LocalTime value={r.redeemedAt} />
                    </td>
                    <td>
                      {r.status === 'pending' ? (
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <span className="pill warn">pending</span>
                          <ActionForm action={markRedemption.bind(null, r.id, 'fulfilled')}>
                            <button type="submit" className="link-btn">
                              Fulfill
                            </button>
                          </ActionForm>
                          <ActionForm action={markRedemption.bind(null, r.id, 'rejected')}>
                            <button
                              type="submit"
                              className="link-btn"
                              style={{ color: 'var(--danger)' }}
                            >
                              Reject
                            </button>
                          </ActionForm>
                        </div>
                      ) : (
                        <span className={`pill ${r.status === 'fulfilled' ? 'live' : 'off'}`}>
                          {r.status === 'fulfilled' ? <span className="dot live" /> : null}
                          {r.status}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {recent.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      No redemptions logged yet.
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
