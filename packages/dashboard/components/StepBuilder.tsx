'use client';

import { useState } from 'react';
import { ActionForm } from '@/components/ActionForm';
import { RANDOM_BRANCH_ROWS } from '@/lib/step-builder';

const KINDS: [string, string][] = [
  ['random', 'Random: one of several'],
  ['action.run', 'Run another action'],
  ['chat.rotate', 'Rotating chat message'],
  ['moment.mark', 'Mark the moment'],
  ['obs.scene', 'OBS: change scene'],
  ['obs.source', 'OBS: show or hide a source'],
  ['obs.filter', 'OBS: filter on or off'],
  ['obs.mute', 'OBS: mute'],
  ['obs.volume', 'OBS: set volume'],
  ['obs.text', 'OBS: change a text source'],
  ['obs.media', 'OBS: restart media'],
  ['obs.replay', 'OBS: save replay buffer'],
  ['obs.chapter', 'OBS: add recording chapter'],
  ['obs.startStream', 'OBS: start stream'],
  ['obs.stopStream', 'OBS: stop stream'],
  ['obs.startRecord', 'OBS: start recording'],
  ['obs.stopRecord', 'OBS: stop recording'],
  ['obs.raw', 'OBS: raw request (owner only)'],
];

const NEEDS_SOURCE = ['obs.filter', 'obs.mute', 'obs.volume', 'obs.text', 'obs.media'];

function Field({
  name,
  label,
  hint,
  ...input
}: {
  name: string;
  label: string;
  hint?: string;
  type?: string;
  defaultValue?: string;
  placeholder?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={`step-${name}`}>{label}</label>
      <input id={`step-${name}`} name={name} {...input} />
      {hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

function Choice({
  name,
  label,
  options,
}: {
  name: string;
  label: string;
  options: [string, string][];
}) {
  return (
    <div className="field">
      <label htmlFor={`step-${name}`}>{label}</label>
      <select id={`step-${name}`} name={name}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

export function StepBuilder({
  action,
  actions,
  isOwner,
}: {
  action: (formData: FormData) => Promise<unknown>;
  actions: { id: number; name: string }[];
  isOwner: boolean;
}) {
  const [kind, setKind] = useState('random');
  const actionOptions: [string, string][] = actions.map((a) => [String(a.id), a.name]);

  return (
    <ActionForm action={action} className="form-card">
      <div className="field">
        <label htmlFor="step-kind">Kind of step</label>
        <select id="step-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {KINDS.filter(([k]) => isOwner || k !== 'obs.raw').map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </div>

      {kind === 'random' ? (
        <>
          {Array.from({ length: RANDOM_BRANCH_ROWS }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed number of identical rows
            <div className="field-row" key={i}>
              <Field name={`weight${i}`} label="Weight" type="number" defaultValue="1" />
              <Field name={`message${i}`} label="Say in chat" />
              <Choice
                name={`action${i}`}
                label="and/or run action"
                options={[['', '—'], ...actionOptions]}
              />
            </div>
          ))}
          <div className="hint">
            A branch with weight 3 is picked three times as often as one with weight 1. Branches can
            hold any steps: edit the JSON above.
          </div>
        </>
      ) : null}

      {kind === 'action.run' ? (
        <>
          <Choice name="actionId" label="Action" options={actionOptions} />
          <div className="hint">
            A loop is refused, and actions can call actions at most 5 levels deep.
          </div>
        </>
      ) : null}

      {kind === 'chat.rotate' ? (
        <div className="field">
          <label htmlFor="step-messages">Messages, one per line</label>
          <textarea id="step-messages" name="messages" rows={4} />
          <div className="hint">
            The next one each time. Posts to Twitch, YouTube and Kick; TikTok cannot be posted to.
          </div>
        </div>
      ) : null}

      {kind === 'moment.mark' ? (
        <>
          {[
            ['marker', 'Twitch stream marker'],
            ['chapter', 'OBS recording chapter'],
            ['replay', 'Save the OBS replay'],
            ['clip', 'Twitch clip, posted to Discord'],
          ].map(([name, label]) => (
            <label className="checkbox-toggle" key={name}>
              <input type="checkbox" name={name} defaultChecked /> {label}
            </label>
          ))}
          <Field
            name="description"
            label="Description"
            hint="Empty: the text after the command, e.g. !moment boss fight"
          />
          <div className="field-row">
            <Field name="discordPurpose" label="Discord channel purpose" placeholder="clips" />
            <Field name="discordWebhook" label="or webhook name" />
          </div>
          <div className="hint">
            Markers and clips are Twitch only. Chapters need OBS 30.2 or newer recording to Hybrid
            MP4; the replay buffer must be running.
          </div>
        </>
      ) : null}

      {kind === 'obs.scene' || kind === 'obs.source' ? (
        <Field name="sceneName" label="Scene name" />
      ) : null}
      {kind === 'obs.source' ? (
        <Field name="sceneItemId" label="Scene item id" type="number" />
      ) : null}
      {NEEDS_SOURCE.includes(kind) ? <Field name="inputName" label="Source name" /> : null}
      {kind === 'obs.filter' ? <Field name="filterName" label="Filter name" /> : null}
      {kind === 'obs.filter' || kind === 'obs.source' ? (
        <Choice
          name="on"
          label="Turn it"
          options={[
            ['on', 'on'],
            ['off', 'off'],
          ]}
        />
      ) : null}
      {kind === 'obs.mute' ? (
        <Choice
          name="mute"
          label="Sound"
          options={[
            ['mute', 'mute'],
            ['unmute', 'unmute'],
            ['toggle', 'toggle'],
          ]}
        />
      ) : null}
      {kind === 'obs.volume' ? (
        <Field name="volumeDb" label="Volume in dB (-100 to 26)" type="number" defaultValue="0" />
      ) : null}
      {kind === 'obs.text' ? <Field name="text" label="New text" /> : null}
      {kind === 'obs.chapter' ? <Field name="chapterName" label="Chapter name (optional)" /> : null}
      {kind === 'obs.raw' ? (
        <>
          <Field name="requestType" label="Request type" placeholder="GetVersion" />
          <div className="field">
            <label htmlFor="step-requestData">Request data (JSON)</label>
            <textarea id="step-requestData" name="requestData" rows={4} className="mono" />
            <div className="hint">Any obs-websocket v5 request. It can change anything in OBS.</div>
          </div>
        </>
      ) : null}

      <button type="submit" className="btn primary">
        Add step
      </button>
    </ActionForm>
  );
}
