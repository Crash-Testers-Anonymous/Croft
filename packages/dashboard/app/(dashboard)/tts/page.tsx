import { ActionForm } from '@/components/ActionForm';
import { UploadForm } from '@/components/UploadForm';
import { ttsApi } from '@/lib/tts';
import {
  addVoiceProfile,
  deleteSfx,
  deleteVoiceProfile,
  removeQueueItem,
  saveEngineCredentials,
  saveTtsSettings,
  skipQueue,
} from '@/lib/tts-actions';

interface QueueItem {
  id: string;
  type: 'tts' | 'sfx' | 'media';
  priority: 'alert' | 'event' | 'chat';
  payload: { text?: string; sfxId?: number; url?: string };
  enqueuedAt: string;
}
interface QueueState {
  current: { item: QueueItem } | null;
  pending: QueueItem[];
  droppedCount: number;
}

/** Matches packages/tts's TtsPayload/SfxPayload/MediaPayload shapes — the
 * queue itself only stores payload, not a precomputed display string. */
function summarizeQueueItem(item: QueueItem, sfx: SfxRow[]): string {
  switch (item.type) {
    case 'tts':
      return item.payload.text ?? '(no text)';
    case 'sfx': {
      const match = sfx.find((s) => s.id === item.payload.sfxId);
      return match?.name ?? `sfx #${item.payload.sfxId}`;
    }
    case 'media':
      return item.payload.url ?? '(no url)';
    default:
      return '(unknown)';
  }
}
interface SfxRow {
  id: number;
  name: string;
  filePath: string;
  durationMs: number | null;
}
interface VoiceProfile {
  id: number;
  platform: string;
  userId: string;
  username: string | null;
  engine: string;
  voiceId: string;
}
interface TtsSettings {
  defaultEngine: string;
  chatTts: {
    enabled: boolean;
    minUserLevel: string;
    maxMessageLength: number;
    blockedWords: string[];
  };
  costControl: { dailyCloudCharacterBudget: number; perUserCloudCooldownMs: number };
}

export default async function TtsPage() {
  let queue: QueueState | null = null;
  let sfx: SfxRow[] = [];
  let voices: VoiceProfile[] = [];
  let settings: TtsSettings | null = null;
  let error: string | null = null;

  try {
    [queue, sfx, voices, settings] = await Promise.all([
      ttsApi.get<QueueState>('/queue'),
      ttsApi.get<SfxRow[]>('/sfx'),
      ttsApi.get<VoiceProfile[]>('/voices'),
      ttsApi.get<TtsSettings>('/settings'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the tts service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>TTS / SFX</h1>
        </div>
      </div>
      <div className="page">
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Queue</h2>
            <span className="meta">{queue?.pending.length ?? 0} pending</span>
          </div>
          <p className="hint">
            To hear the queue, add the <code className="mono">tts-player</code> browser source from
            the Overlays page.
          </p>
          <div className="flowcard" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                {queue?.current
                  ? `Now playing: ${summarizeQueueItem(queue.current.item, sfx)}`
                  : 'Nothing playing'}
              </span>
              <ActionForm action={skipQueue}>
                <button type="submit" className="btn">
                  Skip
                </button>
              </ActionForm>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>type</th>
                  <th>summary</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {queue?.pending.map((i) => (
                  <tr key={i.id}>
                    <td className="mono">{i.type}</td>
                    <td>{summarizeQueueItem(i, sfx)}</td>
                    <td>
                      <ActionForm action={removeQueueItem.bind(null, i.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {(!queue || queue.pending.length === 0) && !error ? (
                  <tr>
                    <td colSpan={3} className="empty-note">
                      Queue is empty.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>SFX library</h2>
          </div>
          <UploadForm
            kind="sfx"
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
          >
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f1_Name">Name</label>
              <input id="f1_Name" name="name" placeholder="airhorn" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f2_File">File (mp3/wav)</label>
              <input id="f2_File" name="file" type="file" accept="audio/mpeg,audio/wav" required />
            </div>
            <button type="submit" className="btn primary">
              Upload
            </button>
          </UploadForm>
          <div className="grid" style={{ marginTop: 12 }}>
            {sfx.map((s) => (
              <div className="card" key={s.id}>
                <div className="card-top">
                  <div className="card-name">{s.name}</div>
                  <ActionForm action={deleteSfx.bind(null, s.id)}>
                    <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                      Delete
                    </button>
                  </ActionForm>
                </div>
                <div className="card-meta">
                  <span className="mono">
                    {s.durationMs ? `${(s.durationMs / 1000).toFixed(1)}s` : '—'}
                  </span>
                </div>
              </div>
            ))}
            {sfx.length === 0 && !error ? (
              <div className="empty-note">No SFX uploaded yet.</div>
            ) : null}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Voice profiles</h2>
            <span className="meta">per-user voice overrides</span>
          </div>
          <ActionForm
            action={addVoiceProfile}
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}
          >
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f3_Platform">Platform</label>
              <select id="f3_Platform" name="platform" defaultValue="twitch">
                <option value="twitch">twitch</option>
                <option value="youtube">youtube</option>
                <option value="tiktok">tiktok</option>
              </select>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f4_User">User ID</label>
              <input id="f4_User" name="userId" required />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f5_Username">Username</label>
              <input id="f5_Username" name="username" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f6_Engine">Engine</label>
              <select id="f6_Engine" name="engine" defaultValue="piper">
                <option value="piper">piper</option>
                <option value="elevenlabs">elevenlabs</option>
                <option value="azure">azure</option>
                <option value="google">google</option>
              </select>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f7_Voice">Voice ID</label>
              <input id="f7_Voice" name="voiceId" required />
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>platform</th>
                  <th>user</th>
                  <th>engine</th>
                  <th>voice</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {voices.map((v) => (
                  <tr key={v.id}>
                    <td className="mono">{v.platform}</td>
                    <td>{v.username ?? v.userId}</td>
                    <td className="mono">{v.engine}</td>
                    <td className="mono">{v.voiceId}</td>
                    <td>
                      <ActionForm action={deleteVoiceProfile.bind(null, v.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {voices.length === 0 && !error ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      No voice profiles yet — everyone uses the default engine.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        {settings ? (
          <div className="section">
            <div className="section-head">
              <h2>Settings</h2>
            </div>
            <ActionForm action={saveTtsSettings} className="form-card">
              <div className="field">
                <label htmlFor="f8_Default">Default engine</label>
                <select id="f8_Default" name="defaultEngine" defaultValue={settings.defaultEngine}>
                  <option value="piper">piper (local, free)</option>
                  <option value="elevenlabs">elevenlabs</option>
                  <option value="azure">azure</option>
                  <option value="google">google</option>
                </select>
              </div>
              <div className="field">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    className="checkbox-toggle"
                    name="chatTtsEnabled"
                    defaultChecked={settings.chatTts.enabled}
                  />
                  Speak chat messages aloud
                </label>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f9_Minimum">Minimum chat level</label>
                  <select
                    id="f9_Minimum"
                    name="minUserLevel"
                    defaultValue={settings.chatTts.minUserLevel}
                  >
                    <option value="everyone">everyone</option>
                    <option value="subscriber">subscriber</option>
                    <option value="vip">vip</option>
                    <option value="moderator">moderator</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="f10_Max">Max message length</label>
                  <input
                    id="f10_Max"
                    name="maxMessageLength"
                    type="number"
                    defaultValue={settings.chatTts.maxMessageLength}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="f11_Blocked">Blocked words (comma-separated)</label>
                <input
                  id="f11_Blocked"
                  name="blockedWords"
                  defaultValue={settings.chatTts.blockedWords.join(', ')}
                />
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f12_Daily">Daily cloud character budget (0 = unlimited)</label>
                  <input
                    id="f12_Daily"
                    name="dailyCloudCharacterBudget"
                    type="number"
                    defaultValue={settings.costControl.dailyCloudCharacterBudget}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f13_Per">Per-user cloud cooldown (ms)</label>
                  <input
                    id="f13_Per"
                    name="perUserCloudCooldownMs"
                    type="number"
                    defaultValue={settings.costControl.perUserCloudCooldownMs}
                  />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save settings
              </button>
            </ActionForm>

            <div className="grid" style={{ marginTop: 16 }}>
              {(['elevenlabs', 'azure', 'google'] as const).map((engine) => (
                <ActionForm
                  action={saveEngineCredentials.bind(null, engine)}
                  className="form-card"
                  style={{ maxWidth: 'none' }}
                  key={engine}
                >
                  <div className="label" style={{ marginBottom: 10 }}>
                    {engine} credentials
                  </div>
                  <div className="field">
                    <label htmlFor="f14_API">API key</label>
                    <input
                      id="f14_API"
                      name="apiKey"
                      type="password"
                      placeholder="never echoed back once saved"
                    />
                  </div>
                  {engine === 'azure' ? (
                    <div className="field">
                      <label htmlFor="azure_region">Region</label>
                      <input id="azure_region" name="region" placeholder="westeurope" />
                    </div>
                  ) : null}
                  <button type="submit" className="btn">
                    Save
                  </button>
                </ActionForm>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
