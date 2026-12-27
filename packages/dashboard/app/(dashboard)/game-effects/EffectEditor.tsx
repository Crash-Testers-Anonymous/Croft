import { EFFECT_LEVELS } from '@streamtool/shared/game-effects';
import { ResultForm } from '@/components/ResultForm';
import { Toggle } from '@/components/Toggle';
import type { EffectRow } from '@/lib/game-effects';
import { deleteEffect, saveEffect, testEffect, toggleEffect } from '@/lib/game-effects-actions';

function priceLine(e: EffectRow, currency: string): string {
  const parts = [];
  if (e.pricePoints !== null) parts.push(e.pricePoints ? `${e.pricePoints} ${currency}` : 'free');
  if (e.priceBits) parts.push(`${e.priceBits} bits`);
  if (e.priceTip) parts.push(`tip ${e.priceTip}`);
  if (e.rewardTitle) parts.push('channel points');
  if (e.giftName) parts.push('gift');
  if (e.onSub || e.onGiftSubs) parts.push('subs');
  return parts.join(', ') || 'not for sale';
}

function NumberField(props: {
  id: string;
  name: string;
  label: string;
  value: number | null;
  hint?: string;
  step?: string;
  min?: number;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        name={props.name}
        type="number"
        min={props.min ?? 0}
        step={props.step}
        defaultValue={props.value ?? ''}
      />
      {props.hint ? <div className="hint">{props.hint}</div> : null}
    </div>
  );
}

export function EffectEditor({ effect: e, canEdit }: { effect: EffectRow; canEdit: boolean }) {
  const id = (name: string) => `effect${e.id}_${name}`;
  const own = (e.definition?.params ?? []).filter((p) => p.by === 'streamer');
  const tone =
    e.kind === 'good' ? 'var(--live)' : e.kind === 'bad' ? 'var(--danger)' : 'var(--text-dim)';
  return (
    <div className={`card ${e.enabled ? '' : 'off'}`}>
      <div className="card-top">
        <div>
          <div className="card-name" style={{ color: tone }}>
            {e.name}
          </div>
          <div className="card-kind">{priceLine(e, 'points')}</div>
        </div>
        {canEdit ? (
          <Toggle id={e.id} defaultOn={e.enabled} action={toggleEffect} label={`${e.name} on`} />
        ) : null}
      </div>
      <div className="card-desc">{e.description}</div>
      {canEdit ? (
        <>
          <ResultForm action={testEffect.bind(null, e.id)}>
            <button type="submit" className="link-btn">
              Try it (free)
            </button>
          </ResultForm>
          <details>
            <summary className="link-btn">Price, length and limits</summary>
            <ResultForm action={saveEffect.bind(null, e.id, e.definition)}>
              <div className="field-row" style={{ marginTop: 12 }}>
                <NumberField
                  id={id('points')}
                  name="pricePoints"
                  label="Loyalty points"
                  value={e.pricePoints}
                  hint="0 = free, empty = not with points"
                />
                <NumberField
                  id={id('bits')}
                  name="priceBits"
                  label="Bits"
                  value={e.priceBits}
                  min={1}
                />
                <NumberField
                  id={id('tip')}
                  name="priceTip"
                  label="Tip or Super Chat"
                  value={e.priceTip}
                  step="0.01"
                  hint="in your tip cup currency"
                />
                <div className="field">
                  <label htmlFor={id('reward')}>Channel point reward</label>
                  <input
                    id={id('reward')}
                    name="rewardTitle"
                    maxLength={100}
                    defaultValue={e.rewardTitle ?? ''}
                  />
                  <div className="hint">exact title; make it on the Rewards page</div>
                </div>
                <div className="field">
                  <label htmlFor={id('gift')}>TikTok gift</label>
                  <input
                    id={id('gift')}
                    name="giftName"
                    maxLength={100}
                    defaultValue={e.giftName ?? ''}
                  />
                </div>
                <NumberField
                  id={id('gifts')}
                  name="onGiftSubs"
                  label="From this many gift subs"
                  value={e.onGiftSubs}
                  min={1}
                />
                <NumberField
                  id={id('cooldown')}
                  name="cooldownSeconds"
                  label="Cooldown (seconds)"
                  value={e.cooldownSeconds}
                />
                <NumberField
                  id={id('length')}
                  name="durationSeconds"
                  label="Length (seconds)"
                  value={e.durationSeconds}
                  hint={e.durationSeconds === 0 ? 'happens at once' : undefined}
                />
                <NumberField
                  id={id('limit')}
                  name="viewerLimit"
                  label="Per viewer per stream"
                  value={e.viewerLimit}
                  min={1}
                  hint="empty = no limit"
                />
                <div className="field">
                  <label htmlFor={id('level')}>For</label>
                  <select id={id('level')} name="minLevel" defaultValue={e.minLevel}>
                    {EFFECT_LEVELS.map((level) => (
                      <option key={level} value={level}>
                        {level === 'everyone' ? 'everyone' : `${level} and up`}
                      </option>
                    ))}
                  </select>
                </div>
                {own.map((p) => (
                  <div className="field" key={p.name}>
                    <label htmlFor={id(p.name)}>{p.label}</label>
                    {p.type === 'choice' ? (
                      <select
                        id={id(p.name)}
                        name={`value.${p.name}`}
                        defaultValue={e.values[p.name] ?? p.default}
                      >
                        {p.options.map((o) => (
                          <option key={o}>{o}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={id(p.name)}
                        name={`value.${p.name}`}
                        type={p.type === 'int' ? 'number' : 'text'}
                        min={p.type === 'int' ? p.min : undefined}
                        max={p.type === 'int' ? p.max : undefined}
                        defaultValue={e.values[p.name] ?? p.default}
                      />
                    )}
                  </div>
                ))}
              </div>
              <div className="field">
                <label htmlFor={id('sub')}>Runs on every new sub</label>
                <input
                  id={id('sub')}
                  name="onSub"
                  type="checkbox"
                  className="checkbox-toggle"
                  defaultChecked={e.onSub}
                />
              </div>
              <div className="field">
                <label htmlFor={id('guest')}>Guest chats may use it</label>
                <input
                  id={id('guest')}
                  name="guestAllowed"
                  type="checkbox"
                  className="checkbox-toggle"
                  defaultChecked={e.guestAllowed}
                />
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ResultForm>
            <ResultForm action={deleteEffect.bind(null, e.id)}>
              <button
                type="submit"
                className="link-btn"
                style={{ color: 'var(--danger)', marginTop: 12 }}
              >
                Remove this effect
              </button>
            </ResultForm>
          </details>
        </>
      ) : null}
    </div>
  );
}
