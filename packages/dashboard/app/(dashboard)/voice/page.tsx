import { schema } from '@streamtool/db';
import { formatWords } from '@streamtool/shared/voice';
import { asc } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { ResultForm } from '@/components/ResultForm';
import { captionStatus } from '@/lib/ai';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { db } from '@/lib/db';
import {
  deleteVoiceTrigger,
  saveVoiceTrigger,
  testVoice,
  type VoiceTrigger,
} from '@/lib/voice-actions';
import { Microphone } from '../captions/Microphone';

const MODES = {
  anywhere: 'Anywhere, also across words ("it iS AND was" has sand)',
  word: 'As a whole word',
  exact: 'Only when nothing else was said',
};

function TriggerForm({
  trigger,
  actions,
}: {
  trigger: VoiceTrigger | null;
  actions: { id: number; name: string }[];
}) {
  const id = (field: string) => `voice_${trigger?.id ?? 'new'}_${field}`;
  return (
    <div className="form-card" style={{ marginBottom: 12, maxWidth: 640 }}>
      <ResultForm action={saveVoiceTrigger.bind(null, trigger?.id ?? null)}>
        <div className="field">
          <label htmlFor={id('name')}>Name</label>
          <input
            id={id('name')}
            name="name"
            required
            maxLength={100}
            defaultValue={trigger?.name ?? ''}
          />
        </div>
        <div className="field">
          <label htmlFor={id('words')}>Words to listen for, one a line</label>
          <textarea
            id={id('words')}
            name="words"
            required
            rows={6}
            defaultValue={trigger ? formatWords(trigger.words) : ''}
            placeholder={'sand\noak_log = oak log, wood'}
          />
          <div className="hint">
            With <code>oak_log = oak log, wood</code> the action gets <code>oak_log</code> when you
            say &quot;oak log&quot; or &quot;wood&quot;. The longest word wins: sandstone is not
            also sand.
          </div>
        </div>
        <div className="field">
          <label htmlFor={id('mode')}>Where to find them</label>
          <select id={id('mode')} name="mode" defaultValue={trigger?.mode ?? 'anywhere'}>
            {Object.entries(MODES).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={id('exceptions')}>Never count these, one a line</label>
          <textarea
            id={id('exceptions')}
            name="exceptions"
            rows={2}
            defaultValue={trigger?.exceptions.join('\n') ?? ''}
            placeholder="thousand"
          />
        </div>
        <div className="field">
          <label htmlFor={id('action')}>Action to run, once for each word</label>
          <select id={id('action')} name="actionId" defaultValue={trigger?.actionId ?? ''}>
            <option value="">None yet</option>
            {actions.map((action) => (
              <option key={action.id} value={action.id}>
                {action.name}
              </option>
            ))}
          </select>
          <div className="hint">
            In its steps, <code>{'{word}'}</code> is the word that was found and{' '}
            <code>{'{said}'}</code> the whole sentence.
          </div>
        </div>
        <div className="field">
          <label htmlFor={id('cooldown')}>Seconds before it can run again</label>
          <input
            id={id('cooldown')}
            name="cooldownSeconds"
            type="number"
            min={0}
            max={3600}
            defaultValue={trigger?.cooldownSeconds ?? 0}
          />
        </div>
        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              className="checkbox-toggle"
              name="enabled"
              defaultChecked={trigger?.enabled ?? true}
            />{' '}
            On
          </label>
        </div>
        <button type="submit" className="btn primary">
          Save
        </button>
      </ResultForm>
      {trigger ? (
        <ResultForm action={deleteVoiceTrigger.bind(null, trigger.id)}>
          <button type="submit" className="link-btn" style={{ marginTop: 10 }}>
            Delete
          </button>
        </ResultForm>
      ) : null}
    </div>
  );
}

export default async function VoicePage() {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  const status = await captionStatus();
  let triggers: VoiceTrigger[] = [];
  let actions: { id: number; name: string }[] = [];
  let error: string | null = null;
  try {
    [triggers, actions] = await Promise.all([
      core.get<VoiceTrigger[]>('/voice/triggers'),
      db()
        .select({ id: schema.actions.id, name: schema.actions.name })
        .from(schema.actions)
        .orderBy(asc(schema.actions.name)),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Voice Triggers</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Say a word and something happens. Your microphone goes to your own speech-to-text server,
          and what you said is not stored. Keep this page or the Captions page open while you
          stream, not both: each of them listens.
        </p>
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}
        {!status?.speech ? (
          <div className="callout danger">
            <div>
              <b>No speech-to-text server is set.</b> Set <code>STT_URL</code> on the ai service.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Microphone</h2>
          </div>
          <Microphone captions={false} />
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Try a sentence</h2>
            <span className="meta">runs nothing</span>
          </div>
          <div className="form-card" style={{ maxWidth: 640 }}>
            <ResultForm action={testVoice}>
              <div className="field">
                <label htmlFor="voice_text">What you would say</label>
                <input id="voice_text" name="text" required maxLength={500} />
              </div>
              <button type="submit" className="btn">
                Try
              </button>
            </ResultForm>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Triggers</h2>
            <span className="meta">{triggers.length} total</span>
          </div>
          {triggers.map((trigger) => (
            <details key={trigger.id}>
              <summary>
                {trigger.name}{' '}
                <span className="meta">
                  {trigger.words.length} words{trigger.enabled ? '' : ', off'}
                </span>
              </summary>
              <TriggerForm trigger={trigger} actions={actions} />
            </details>
          ))}
          <h3>New trigger</h3>
          <TriggerForm key={`new-${triggers.length}`} trigger={null} actions={actions} />
        </div>
      </div>
    </>
  );
}
