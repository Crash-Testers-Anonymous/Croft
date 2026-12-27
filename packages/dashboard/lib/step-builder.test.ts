import { describe, expect, it } from 'vitest';
import { addsRawObs, buildStep } from './step-builder';

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe('buildStep', () => {
  it('builds named OBS steps', () => {
    expect(buildStep(form({ kind: 'obs.mute', inputName: 'Mic', mute: 'toggle' }))).toEqual({
      stepType: 'obs.command',
      params: { action: 'ToggleInputMute', inputName: 'Mic' },
    });
    expect(
      buildStep(form({ kind: 'obs.volume', inputName: 'Music', volumeDb: '-12' })).params,
    ).toEqual({ action: 'SetInputVolume', inputName: 'Music', inputVolumeDb: -12 });
    expect(() => buildStep(form({ kind: 'obs.volume', inputName: 'M', volumeDb: '40' }))).toThrow();
    expect(() => buildStep(form({ kind: 'obs.filter', inputName: 'Cam' }))).toThrow(/Filter/);
  });

  it('builds a random step from filled rows only', () => {
    const step = buildStep(
      form({ kind: 'random', weight0: '3', message0: 'a', action1: '7', weight2: '9' }),
    );
    expect(step.params.branches).toEqual([
      { weight: 3, steps: [{ stepType: 'chat.send', params: { message: 'a' } }] },
      { weight: 1, steps: [{ stepType: 'action.run', params: { actionId: 7 } }] },
    ]);
    expect(() => buildStep(form({ kind: 'random', message0: 'only' }))).toThrow(/two/);
  });

  it('records only the parts switched off for mark the moment', () => {
    expect(buildStep(form({ kind: 'moment.mark', marker: 'on', clip: 'on' })).params).toEqual({
      chapter: false,
      replay: false,
    });
  });
});

describe('addsRawObs', () => {
  const raw = (type: string) => ({ stepType: 'obs.raw', params: { requestType: type } });
  const nested = (type: string) => ({
    stepType: 'random',
    params: { branches: [{ steps: [raw(type)] }] },
  });

  it('lets an existing request stay, move or go', () => {
    expect(addsRawObs([raw('A')], [{ stepType: 'delay', params: {} }, raw('A')])).toBe(false);
    expect(addsRawObs([raw('A')], [])).toBe(false);
  });

  it('catches a new, changed, copied or nested request', () => {
    expect(addsRawObs([], [raw('A')])).toBe(true);
    expect(addsRawObs([raw('A')], [raw('B')])).toBe(true);
    expect(addsRawObs([raw('A')], [raw('A'), raw('A')])).toBe(true);
    expect(addsRawObs([], [nested('A')])).toBe(true);
  });
});
