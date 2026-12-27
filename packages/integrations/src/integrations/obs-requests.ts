/**
 * Turns an obs.command or obs.raw payload into one obs-websocket v5 request. Named actions accept
 * only their own fields; the free-form request is a separate step type that only the dashboard
 * owner can add.
 */

export interface ObsRequest {
  requestType: string;
  requestData: Record<string, unknown>;
}

export type ObsRequestResult = ObsRequest | { error: string };

/** The requests that always passed their fields straight through. */
const PASS_THROUGH = new Set([
  'SetCurrentProgramScene',
  'SetSceneItemEnabled',
  'StartStream',
  'StopStream',
  'StartRecord',
  'StopRecord',
]);

const MAX_NAME = 200;
const MAX_TEXT = 1000;

class Invalid extends Error {}

function name(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  if (typeof value !== 'string' || !value.trim()) throw new Invalid(`${field} is required`);
  return value.slice(0, MAX_NAME);
}

function flag(payload: Record<string, unknown>, field: string): boolean {
  const value = payload[field];
  if (typeof value !== 'boolean') throw new Invalid(`${field} must be true or false`);
  return value;
}

const NAMED: Record<string, (payload: Record<string, unknown>) => ObsRequest> = {
  SetSourceFilterEnabled: (p) => ({
    requestType: 'SetSourceFilterEnabled',
    requestData: {
      sourceName: name(p, 'sourceName'),
      filterName: name(p, 'filterName'),
      filterEnabled: flag(p, 'filterEnabled'),
    },
  }),
  SetInputMute: (p) => ({
    requestType: 'SetInputMute',
    requestData: { inputName: name(p, 'inputName'), inputMuted: flag(p, 'inputMuted') },
  }),
  ToggleInputMute: (p) => ({
    requestType: 'ToggleInputMute',
    requestData: { inputName: name(p, 'inputName') },
  }),
  SetInputVolume: (p) => {
    const db = Number(p.inputVolumeDb);
    // OBS's own range; anything outside is a typo that could blow out the mix.
    if (p.inputVolumeDb === '' || !Number.isFinite(db) || db < -100 || db > 26) {
      throw new Invalid('inputVolumeDb must be between -100 and 26');
    }
    return {
      requestType: 'SetInputVolume',
      requestData: { inputName: name(p, 'inputName'), inputVolumeDb: db },
    };
  },
  SetText: (p) => ({
    requestType: 'SetInputSettings',
    requestData: {
      inputName: name(p, 'inputName'),
      inputSettings: { text: String(p.text ?? '').slice(0, MAX_TEXT) },
      overlay: true,
    },
  }),
  RestartMedia: (p) => ({
    requestType: 'TriggerMediaInputAction',
    requestData: {
      inputName: name(p, 'inputName'),
      mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART',
    },
  }),
  SaveReplayBuffer: () => ({ requestType: 'SaveReplayBuffer', requestData: {} }),
  CreateRecordChapter: (p) => ({
    requestType: 'CreateRecordChapter',
    requestData: p.chapterName ? { chapterName: String(p.chapterName).slice(0, MAX_NAME) } : {},
  }),
};

export function buildObsRequest(
  commandType: string,
  payload: Record<string, unknown>,
): ObsRequestResult {
  // Keys starting with "_" are core's bookkeeping, never OBS request fields.
  const fields = Object.fromEntries(Object.entries(payload).filter(([k]) => !k.startsWith('_')));
  if (commandType === 'obs.raw') {
    const requestType = String(fields.requestType ?? '');
    if (!/^[A-Za-z]{1,64}$/.test(requestType)) return { error: 'requestType is required' };
    const data = fields.requestData ?? {};
    if (typeof data !== 'object' || Array.isArray(data)) {
      return { error: 'requestData must be an object' };
    }
    return { requestType, requestData: data as Record<string, unknown> };
  }

  const { action, ...rest } = fields;
  if (typeof action === 'string' && PASS_THROUGH.has(action)) {
    return { requestType: action, requestData: rest };
  }
  if (typeof action !== 'string' || !Object.hasOwn(NAMED, action)) {
    return { error: `unsupported obs action "${action}"` };
  }
  try {
    return NAMED[action](rest);
  } catch (err) {
    if (err instanceof Invalid) return { error: `${action}: ${err.message}` };
    throw err;
  }
}
