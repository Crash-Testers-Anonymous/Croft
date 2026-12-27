import { describe, expect, it } from 'vitest';
import { buildObsRequest } from './obs-requests.js';

const named = (payload: Record<string, unknown>) => buildObsRequest('obs.command', payload);

describe('buildObsRequest', () => {
  it('keeps the original six passing their fields through', () => {
    expect(named({ action: 'SetCurrentProgramScene', sceneName: 'BRB', _runId: 4 })).toEqual({
      requestType: 'SetCurrentProgramScene',
      requestData: { sceneName: 'BRB' },
    });
  });

  it('maps the named actions and drops unknown fields', () => {
    expect(named({ action: 'SetText', inputName: 'Now', text: 'hi', url: 'x' })).toEqual({
      requestType: 'SetInputSettings',
      requestData: { inputName: 'Now', inputSettings: { text: 'hi' }, overlay: true },
    });
    expect(named({ action: 'RestartMedia', inputName: 'Intro' })).toMatchObject({
      requestType: 'TriggerMediaInputAction',
    });
    expect(
      named({
        action: 'SetSourceFilterEnabled',
        sourceName: 'Cam',
        filterName: 'Blur',
        filterEnabled: false,
      }),
    ).toMatchObject({ requestData: { filterEnabled: false } });
    expect(named({ action: 'CreateRecordChapter' })).toEqual({
      requestType: 'CreateRecordChapter',
      requestData: {},
    });
  });

  it('rejects missing or out-of-range fields', () => {
    expect(named({ action: 'SetInputMute', inputName: 'Mic', inputMuted: 'yes' })).toHaveProperty(
      'error',
    );
    expect(named({ action: 'SetInputVolume', inputName: 'Mic', inputVolumeDb: 30 })).toHaveProperty(
      'error',
    );
    expect(named({ action: 'SetInputVolume', inputName: 'Mic', inputVolumeDb: '' })).toHaveProperty(
      'error',
    );
    expect(named({ action: 'ToggleInputMute' })).toHaveProperty('error');
  });

  it('only sends a free-form request from the obs.raw step', () => {
    expect(named({ action: 'SetStreamServiceSettings' })).toHaveProperty('error');
    expect(named({ action: 'constructor' })).toHaveProperty('error');
    expect(buildObsRequest('obs.raw', { requestType: 'GetVersion', _runId: 1 })).toEqual({
      requestType: 'GetVersion',
      requestData: {},
    });
    expect(buildObsRequest('obs.raw', { requestType: 'a b' })).toHaveProperty('error');
    expect(buildObsRequest('obs.raw', { requestType: 'X', requestData: [1] })).toHaveProperty(
      'error',
    );
  });
});
