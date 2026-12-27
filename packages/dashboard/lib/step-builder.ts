/** Turns the "Add a step" form into an action step, and spots new free-form OBS requests. */

export interface Step {
  stepType: string;
  params: Record<string, unknown>;
}

function text(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function required(form: FormData, key: string, label: string): string {
  const value = text(form, key);
  if (!value) throw new Error(`${label} is required.`);
  return value;
}

function json(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
}

const obs = (action: string, params: Record<string, unknown> = {}): Step => ({
  stepType: 'obs.command',
  params: { action, ...params },
});

export const RANDOM_BRANCH_ROWS = 4;

export function buildStep(form: FormData): Step {
  const kind = text(form, 'kind');
  const inputName = () => required(form, 'inputName', 'Source name');
  switch (kind) {
    case 'obs.scene':
      return obs('SetCurrentProgramScene', {
        sceneName: required(form, 'sceneName', 'Scene name'),
      });
    case 'obs.source':
      return obs('SetSceneItemEnabled', {
        sceneName: required(form, 'sceneName', 'Scene name'),
        sceneItemId: Number(required(form, 'sceneItemId', 'Scene item id')),
        sceneItemEnabled: text(form, 'on') === 'on',
      });
    case 'obs.filter':
      return obs('SetSourceFilterEnabled', {
        sourceName: inputName(),
        filterName: required(form, 'filterName', 'Filter name'),
        filterEnabled: text(form, 'on') === 'on',
      });
    case 'obs.mute': {
      const mute = text(form, 'mute');
      return mute === 'toggle'
        ? obs('ToggleInputMute', { inputName: inputName() })
        : obs('SetInputMute', { inputName: inputName(), inputMuted: mute === 'mute' });
    }
    case 'obs.volume': {
      const volume = Number(required(form, 'volumeDb', 'Volume'));
      if (!Number.isFinite(volume) || volume < -100 || volume > 26) {
        throw new Error('Volume must be between -100 and 26 dB.');
      }
      return obs('SetInputVolume', { inputName: inputName(), inputVolumeDb: volume });
    }
    case 'obs.text':
      return obs('SetText', { inputName: inputName(), text: text(form, 'text') });
    case 'obs.media':
      return obs('RestartMedia', { inputName: inputName() });
    case 'obs.replay':
      return obs('SaveReplayBuffer');
    case 'obs.chapter': {
      const chapterName = text(form, 'chapterName');
      return obs('CreateRecordChapter', chapterName ? { chapterName } : {});
    }
    case 'obs.startStream':
      return obs('StartStream');
    case 'obs.stopStream':
      return obs('StopStream');
    case 'obs.startRecord':
      return obs('StartRecord');
    case 'obs.stopRecord':
      return obs('StopRecord');
    case 'obs.raw': {
      const raw = text(form, 'requestData');
      return {
        stepType: 'obs.raw',
        params: {
          requestType: required(form, 'requestType', 'Request type'),
          requestData: raw ? json(raw, 'Request data') : {},
        },
      };
    }
    case 'action.run':
      return {
        stepType: 'action.run',
        params: { actionId: Number(required(form, 'actionId', 'Action')) },
      };
    case 'random': {
      const branches = [];
      for (let i = 0; i < RANDOM_BRANCH_ROWS; i++) {
        const message = text(form, `message${i}`);
        const actionId = Number(text(form, `action${i}`));
        const steps: Step[] = [];
        if (message) steps.push({ stepType: 'chat.send', params: { message } });
        if (actionId) steps.push({ stepType: 'action.run', params: { actionId } });
        if (steps.length === 0) continue;
        const weight = Number(text(form, `weight${i}`) || 1);
        if (!(weight > 0)) throw new Error('A branch weight must be above 0.');
        branches.push({ weight, steps });
      }
      if (branches.length < 2) throw new Error('A random step needs at least two branches.');
      return { stepType: 'random', params: { branches } };
    }
    case 'chat.rotate': {
      const messages = text(form, 'messages')
        .split('\n')
        .map((m) => m.trim())
        .filter(Boolean);
      if (messages.length === 0) throw new Error('Add at least one message.');
      return { stepType: 'chat.rotate', params: { messages } };
    }
    case 'moment.mark': {
      const params: Record<string, unknown> = {};
      for (const part of ['marker', 'chapter', 'replay', 'clip']) {
        if (form.get(part) !== 'on') params[part] = false;
      }
      for (const key of ['description', 'discordPurpose', 'discordWebhook']) {
        if (text(form, key)) params[key] = text(form, key);
      }
      return { stepType: 'moment.mark', params };
    }
    default:
      throw new Error('Pick a kind of step.');
  }
}

/** Every free-form OBS request in a step list, random branches included, as comparable strings. */
function rawRequests(steps: unknown): string[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    const { stepType, params } = (step ?? {}) as Partial<Step>;
    if (stepType === 'obs.raw') {
      return [JSON.stringify([params?.requestType, params?.requestData ?? {}])];
    }
    const branches = params?.branches;
    return stepType === 'random' && Array.isArray(branches)
      ? branches.flatMap((b) => rawRequests((b as { steps?: unknown } | null)?.steps))
      : [];
  });
}

/** True when `next` holds a free-form request that `previous` did not: only the owner may do
 * that. Keeping, moving or removing an existing one is fine. */
export function addsRawObs(previous: unknown, next: unknown): boolean {
  const spare = rawRequests(previous);
  return rawRequests(next).some((request) => {
    const i = spare.indexOf(request);
    if (i < 0) return true;
    spare.splice(i, 1);
    return false;
  });
}
