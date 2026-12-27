import { schema } from '@streamtool/db';
import { LANGUAGES, normaliseSpeechSettings } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { captionStatus } from '@/lib/ai';
import { getCurrentUserRole } from '@/lib/authz';
import { saveSpeechSettings } from '@/lib/captions-actions';
import { db } from '@/lib/db';
import { Microphone } from './Microphone';

function LanguageSelect(props: { name: string; label: string; value: string; none?: string }) {
  return (
    <div className="field">
      <label htmlFor={`captions_${props.name}`}>{props.label}</label>
      <select id={`captions_${props.name}`} name={props.name} defaultValue={props.value}>
        {props.none ? <option value="">{props.none}</option> : null}
        {Object.entries(LANGUAGES).map(([code, name]) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
}

export default async function CaptionsPage() {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  const [row] = await db().select().from(schema.speechConfig).where(eq(schema.speechConfig.id, 1));
  const s = normaliseSpeechSettings(row?.settings);
  const status = await captionStatus();

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Captions &amp; Translation</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Keep this page open while you stream. It listens to your microphone and your own
          speech-to-text server turns it into text for the <code>/overlays/captions</code> browser
          source. The browser&apos;s cloud speech feature is not used.
        </p>
        <p className="page-intro">
          {status?.speechHost ? (
            <>
              Microphone audio goes to <code>{status.speechHost}</code>.
            </>
          ) : (
            'Microphone audio goes nowhere until a speech-to-text server is set.'
          )}
        </p>

        {!status ? (
          <div className="callout danger">
            <div>
              <b>The ai service is unreachable.</b> Captions and translation are not working.
            </div>
          </div>
        ) : !status.speech ? (
          <div className="callout danger">
            <div>
              <b>No speech-to-text server is set.</b> Set <code>STT_URL</code> on the ai service.
            </div>
          </div>
        ) : null}
        {status && !status.translation ? (
          <div className="callout danger">
            <div>
              <b>No AI provider is set,</b> so nothing can be translated.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Microphone</h2>
          </div>
          <Microphone />
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Languages and chat translation</h2>
          </div>
          <ActionForm action={saveSpeechSettings} className="form-card">
            <div className="field-row">
              <LanguageSelect
                name="spokenLanguage"
                label="Language you speak"
                value={s.spokenLanguage}
                none="Detect automatically"
              />
              <LanguageSelect
                name="captionTranslateTo"
                label="Second caption line"
                value={s.captionTranslateTo}
                none="None"
              />
              <LanguageSelect
                name="chatTranslateTo"
                label="Translate chat into"
                value={s.chatTranslateTo}
              />
            </div>
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="autoTranslate"
                  defaultChecked={s.autoTranslate}
                />{' '}
                Translate foreign chat messages automatically
              </label>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="captions_autoOutput">Show automatic translations</label>
                <select id="captions_autoOutput" name="autoOutput" defaultValue={s.autoOutput}>
                  <option value="overlay">On the overlay</option>
                  <option value="chat">In chat</option>
                  <option value="both">Both</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="captions_autoPerMinute">Most per minute</label>
                <input
                  id="captions_autoPerMinute"
                  name="autoPerMinute"
                  type="number"
                  min={1}
                  max={60}
                  defaultValue={s.autoPerMinute}
                />
              </div>
              <div className="field">
                <label htmlFor="captions_model">Translation model</label>
                <select
                  id="captions_model"
                  name="model"
                  defaultValue={status?.models.includes(s.model) ? s.model : ''}
                >
                  <option value="">Default ({status?.models[0] ?? 'local model'})</option>
                  {status?.models.slice(1).map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <div className="hint">
                <code>!translate [to:es] text</code> translates on request; on its own it translates
                the last chat message. TikTok cannot receive chat messages from Croft, so TikTok
                translations always appear on the captions overlay instead. Messages your
                auto-moderation rules would catch, and messages with links, are never translated.
              </div>
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
