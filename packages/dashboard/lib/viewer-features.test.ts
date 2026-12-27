import { describe, expect, it } from 'vitest';
import { featureStates } from './viewer-features';

const row = (id: number, stepType: string, enabled: boolean) => ({
  id,
  name: `a${id}`,
  stepType,
  enabled,
});

describe('featureStates', () => {
  it('is on only when every action of the feature is enabled', () => {
    const [, lurk] = featureStates([row(1, 'lurk.start', true), row(2, 'lurk.return', false)]);
    expect(lurk.on).toBe(false);
    expect(lurk.missing).toEqual([]);
    expect(lurk.actions.map((a) => a.id)).toEqual([1, 2]);
  });

  it('names the steps nothing runs', () => {
    const [checkin, lurk] = featureStates([row(1, 'lurk.start', true)]);
    expect(checkin).toMatchObject({ on: false, actions: [], missing: ['checkin.claim'] });
    expect(lurk.missing).toEqual(['lurk.return']);
  });
});
