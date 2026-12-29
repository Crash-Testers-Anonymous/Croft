import { schema } from '@streamtool/db';
import {
  DEFAULT_THEME,
  LIGHT_EVENTS,
  type LightEventKey,
  normaliseLightsSettings,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { getCurrentUserRole } from '@/lib/authz';
import { db } from '@/lib/db';
import { integrationsFetch } from '@/lib/integrations-api';
import { fetchIntegrationStatuses } from '@/lib/integrations-status';
import { saveLights, testLights } from '@/lib/lights-actions';

async function listLights(): Promise<{ id: string; name: string }[] | string> {
  try {
    const res = await integrationsFetch('/integrations/homeassistant/entities');
    const body = await res.json();
    return res.ok ? body : String(body.error ?? res.status);
  } catch {
    return 'The integrations service is unreachable.';
  }
}

export default async function LightsPage() {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, 'homeassistant'));
  const s = normaliseLightsSettings(row?.config);
  const hasToken = Boolean(row?.config.accessToken);
  const configured = Boolean(s.url && hasToken);
  const found = configured ? await listLights() : [];
  const error = typeof found === 'string' ? found : null;
  // Chosen lights stay listed when Home Assistant cannot be asked, so saving never drops them.
  const lights = typeof found === 'string' ? [] : [...found];
  for (const id of s.entities) {
    if (!lights.some((l) => l.id === id)) lights.push({ id, name: id });
  }
  const live = (await fetchIntegrationStatuses()).get('homeassistant');

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Room Lights</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Stream events change your Home Assistant lights for a moment, then put them back the way
          they were. Only the lights you tick here are ever touched.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Could not list your lights:</b> {error} A change you just saved takes up to 15
              seconds to apply.
            </div>
          </div>
        ) : null}
        {live?.enabled && live.lastError ? (
          <div className="callout danger">
            <div>
              <b>The last light change failed:</b> {live.lastError}
            </div>
          </div>
        ) : null}

        <ActionForm action={saveLights} className="form-card" style={{ maxWidth: 860 }}>
          <div className="field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                className="checkbox-toggle"
                name="enabled"
                defaultChecked={row?.enabled ?? false}
              />{' '}
              Room lights on
            </label>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="lights_url">Home Assistant address</label>
              <input
                id="lights_url"
                name="url"
                type="url"
                defaultValue={s.url}
                placeholder="http://homeassistant.local:8123"
              />
            </div>
            <div className="field">
              <label htmlFor="lights_token">Long-lived access token</label>
              <input
                id="lights_token"
                name="accessToken"
                type="password"
                autoComplete="off"
                placeholder={hasToken ? 'saved — leave empty to keep' : 'paste token'}
              />
              <div className="hint">Stored encrypted. Changing the address asks for it again.</div>
            </div>
          </div>

          <div className="field">
            <span>Lights to use</span>
            {lights.length ? (
              lights.map((light) => (
                <label key={light.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    className="checkbox-toggle"
                    name="entities"
                    value={light.id}
                    defaultChecked={s.entities.includes(light.id)}
                  />{' '}
                  {light.name} <code>{light.id}</code>
                </label>
              ))
            ) : (
              <div className="hint">Save the address and token first, then reload this page.</div>
            )}
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Colour</th>
                  <th>Effect</th>
                  <th>Brightness %</th>
                  <th>Seconds</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(LIGHT_EVENTS) as LightEventKey[]).map((key) => (
                  <tr key={key}>
                    <td>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          type="checkbox"
                          className="checkbox-toggle"
                          name={`${key}_enabled`}
                          defaultChecked={s.rules[key].enabled}
                        />{' '}
                        {LIGHT_EVENTS[key].label}
                      </label>
                      <div className="hint">{LIGHT_EVENTS[key].platforms}</div>
                    </td>
                    <td>
                      <input
                        type="color"
                        name={`${key}_colour`}
                        defaultValue={s.rules[key].colour}
                        aria-label={`${LIGHT_EVENTS[key].label} colour`}
                      />
                    </td>
                    <td>
                      <select
                        name={`${key}_mode`}
                        defaultValue={s.rules[key].mode}
                        aria-label={`${LIGHT_EVENTS[key].label} effect`}
                      >
                        <option value="solid">Colour</option>
                        <option value="flash">Flash</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        name={`${key}_brightness`}
                        min={1}
                        max={100}
                        defaultValue={s.rules[key].brightness}
                        aria-label={`${LIGHT_EVENTS[key].label} brightness`}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        name={`${key}_seconds`}
                        min={1}
                        max={120}
                        defaultValue={s.rules[key].seconds}
                        aria-label={`${LIGHT_EVENTS[key].label} seconds`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="field-row">
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="commandEnabled"
                  defaultChecked={s.commandEnabled}
                />{' '}
                Viewers can use <code>!light colour</code>
              </label>
            </div>
            <div className="field">
              <label htmlFor="lights_commandSeconds">Seconds per command</label>
              <input
                id="lights_commandSeconds"
                name="commandSeconds"
                type="number"
                min={1}
                max={120}
                defaultValue={s.commandSeconds}
              />
            </div>
          </div>
          <div className="field">
            <div className="hint">
              The command&apos;s cooldown and who may use it are set on the Commands page. TikTok
              viewers can use it, but cannot be answered in chat.
            </div>
          </div>
          <button type="submit" className="btn primary">
            Save
          </button>
        </ActionForm>

        {configured && s.entities.length ? (
          <ActionForm action={testLights} className="form-card">
            <div className="field">
              <label htmlFor="lights_test">Test colour</label>
              <input
                id="lights_test"
                name="colour"
                type="color"
                defaultValue={DEFAULT_THEME.primary}
                style={{ width: 72, height: 36, padding: 2 }}
              />
            </div>
            <button type="submit" className="btn">
              Flash the lights
            </button>
          </ActionForm>
        ) : null}
      </div>
    </>
  );
}
