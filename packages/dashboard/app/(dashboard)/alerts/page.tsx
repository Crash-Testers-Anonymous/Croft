import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import {
  deleteAlertVariant,
  removeShoutoutFriend,
  saveAlertVariant,
  testEffect,
  testFireAlert,
} from '@/lib/alerts-actions';
import { getCurrentUserRole } from '@/lib/authz';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';
import { Control, type Field, type OverlayAsset } from '../overlays/OverlaySettings';
import { FriendPicker } from './FriendPicker';
import { ShoutoutForm } from './ShoutoutForm';
import { TestButton } from './TestButton';

interface AlertType {
  type: string;
  label: string;
  platforms: string[];
  amount: string;
}
interface Variant {
  id: number;
  eventType: string;
  name: string;
  minAmount: number;
  enabled: boolean;
  config: Record<string, unknown>;
}
const UNIT_LABELS: Record<string, string> = {
  coins: 'TikTok coins',
  memberships: 'YouTube memberships',
  money: 'money (Throne)',
};

interface Friend {
  id: number;
  platform: string;
  username: string;
  displayName: string;
}
interface AlertData {
  types: AlertType[];
  schema: Field[];
  variants: Variant[];
}

function VariantForm({
  type,
  variant,
  schema,
  assets,
}: {
  type: AlertType;
  variant: Variant | null;
  schema: Field[];
  assets: OverlayAsset[];
}) {
  const prefix = `av_${type.type}_${variant?.id ?? 'new'}`;
  return (
    <ActionForm
      action={saveAlertVariant.bind(null, variant?.id ?? null, type.type)}
      className="form-card"
    >
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${prefix}_name`}>Name</label>
          <input
            id={`${prefix}_name`}
            name="name"
            required
            maxLength={80}
            defaultValue={variant?.name}
          />
        </div>
        {type.amount ? (
          <div className="field">
            <label htmlFor={`${prefix}_min`}>From amount ({type.amount})</label>
            <input
              id={`${prefix}_min`}
              name="minAmount"
              type="number"
              step="any"
              min={0}
              defaultValue={variant?.minAmount ?? 0}
            />
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={`${prefix}_on`}>Enabled</label>
          <input
            id={`${prefix}_on`}
            name="enabled"
            type="checkbox"
            defaultChecked={variant?.enabled ?? true}
            style={{ width: 'auto', alignSelf: 'flex-start' }}
          />
        </div>
      </div>
      {schema
        .filter((field) => field.key !== 'unit' || type.type === 'gift')
        .map((field) => {
          const id = `${prefix}_${field.key}`;
          return (
            <div className="field" key={field.key}>
              <label htmlFor={id}>{field.label}</label>
              <Control
                id={id}
                field={field}
                value={variant?.config[field.key] ?? (field as { default?: unknown }).default}
                assets={assets}
              />
              {field.hint ? <div className="hint">{field.hint}</div> : null}
            </div>
          );
        })}
      <button type="submit" className="btn primary">
        {variant ? 'Save' : 'Add'}
      </button>
    </ActionForm>
  );
}

export default async function AlertsPage() {
  // Same gate as the Overlays page: the browser-source URL carries the overlays token.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let data: AlertData = { types: [], schema: [], variants: [] };
  let assets: OverlayAsset[] = [];
  let friends: Friend[] = [];
  let error: string | null = null;
  try {
    [data, assets, friends] = await Promise.all([
      overlaysApi.get<AlertData>('/overlays/alerts/variants'),
      overlaysApi.get<OverlayAsset[]>('/overlays/assets'),
      overlaysApi.get<Friend[]>('/overlays/shoutout/friends'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Alerts</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Sounds, pictures, texts and amount tiers for the alert box. A type with no variant keeps
          the built-in alert. Types with a variant pass names and messages through auto-mod; to
          check the built-in alerts too, switch it on in the alert-box settings. When several
          variants share the highest amount reached, one is picked at random. Upload files and set
          the overlay-wide defaults on the Overlays page. In OBS add{' '}
          <code className="mono">{overlayPublicUrl('/overlays/alert-box')}</code> as a Browser
          Source and tick “Control audio via OBS” to mix its sound.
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
            <h2>Emote effects</h2>
            <span className="meta">
              emotes and combos from Twitch and Kick chat; emoji and 7TV/BTTV/FFZ words from every
              platform. YouTube and TikTok do not send their own emote images.
            </span>
          </div>
          <p className="hint">
            Add <code className="mono">{overlayPublicUrl('/overlays/emote-fx')}</code> to OBS.{' '}
            <code>!kappagen</code> is on the Commands page, switched off (30s cooldown). To start an
            effect from any event or reward, add the step{' '}
            <code className="mono">
              {'{ "stepType": "fx.start", "params": { "effect": "fireworks" } }'}
            </code>{' '}
            to its action (confetti, fireworks, hearts or kappagen). Combo and size settings are on
            the Overlays page.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {['kappagen', 'confetti', 'fireworks', 'hearts'].map((effect) => (
              <TestButton
                key={effect}
                label={`Test ${effect}`}
                action={testEffect.bind(null, effect)}
              />
            ))}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Shoutout card</h2>
            <span className="meta">
              clips and last game are Twitch only; other platforms show name and picture. Automatic
              raid shoutouts are Twitch only; friends work wherever they chat.
            </span>
          </div>
          <p className="hint">
            Add <code className="mono">{overlayPublicUrl('/overlays/shoutout')}</code> to OBS.
            Raiders (off by default) are on the Overlays page under shoutout settings. Friends get a
            card on their first message of a stream. For a chat command, make a mod-only command
            with the step{' '}
            <code className="mono">{'{ "stepType": "shoutout.card", "params": {} }'}</code> (and{' '}
            <code className="mono">twitch.shoutout</code> if you want Twitch's own too). Cards play
            one at a time.
          </p>
          <ShoutoutForm />
          {friends.map((friend) => (
            <div key={friend.id} style={{ display: 'flex', gap: 10, margin: '8px 0' }}>
              <span>
                {friend.displayName} ({friend.platform}, {friend.username})
              </span>
              <ActionForm action={removeShoutoutFriend.bind(null, friend.id)}>
                <button type="submit" className="link-btn">
                  Remove
                </button>
              </ActionForm>
            </div>
          ))}
          <FriendPicker />
        </div>

        {data.types.map((type) => {
          const variants = data.variants.filter((v) => v.eventType === type.type);
          return (
            <div className="section" key={type.type}>
              <div className="section-head">
                <h2>{type.label}</h2>
                <span className="meta">
                  {type.platforms.length
                    ? `sent by ${type.platforms.join(', ')}; no other platform sends it`
                    : 'no connected platform sends this today'}
                </span>
                <TestButton action={testFireAlert.bind(null, type.type, null, 0)} />
              </div>
              {variants.map((variant) => (
                <details key={variant.id} style={{ marginBottom: 8 }}>
                  <summary>
                    <b>{variant.name}</b>
                    {type.amount ? ` · from ${variant.minAmount}` : ''}
                    {type.type === 'gift' && UNIT_LABELS[String(variant.config.unit)]
                      ? ` ${UNIT_LABELS[String(variant.config.unit)]}`
                      : ''}
                    {variant.enabled ? '' : ' · off'}
                  </summary>
                  <div style={{ display: 'flex', gap: 10, margin: '10px 0' }}>
                    <TestButton
                      label="Test this variant"
                      action={testFireAlert.bind(
                        null,
                        type.type,
                        variant.id,
                        variant.minAmount,
                        String(variant.config.unit ?? ''),
                      )}
                    />
                    <ActionForm action={deleteAlertVariant.bind(null, variant.id)}>
                      <button type="submit" className="btn danger">
                        Delete
                      </button>
                    </ActionForm>
                  </div>
                  <VariantForm type={type} variant={variant} schema={data.schema} assets={assets} />
                </details>
              ))}
              <details>
                <summary className="link-btn">Add a variant</summary>
                <VariantForm type={type} variant={null} schema={data.schema} assets={assets} />
              </details>
            </div>
          );
        })}
      </div>
    </>
  );
}
