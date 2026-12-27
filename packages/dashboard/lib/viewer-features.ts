/** The viewer features that are switched on and off by enabling their seeded actions. */
export const VIEWER_FEATURES = [
  { key: 'checkin', label: 'Daily check-in', steps: ['checkin.claim'] },
  { key: 'lurk', label: 'Lurk and welcome back', steps: ['lurk.start', 'lurk.return'] },
  { key: 'rank', label: '!rank command', steps: ['rank.show'] },
  { key: 'walkon', label: 'Walk-ons', steps: ['walkon.play'] },
] as const;

export type ViewerFeatureKey = (typeof VIEWER_FEATURES)[number]['key'];

export interface FeatureState {
  key: ViewerFeatureKey;
  label: string;
  actions: Array<{ id: number; name: string; enabled: boolean }>;
  /** Step types no action runs, e.g. because an action of the same name already existed. */
  missing: string[];
  on: boolean;
}

export function featureStates(
  rows: Array<{ id: number; name: string; enabled: boolean; stepType: string }>,
): FeatureState[] {
  return VIEWER_FEATURES.map((feature) => {
    const steps: readonly string[] = feature.steps;
    const mine = rows.filter((r) => steps.includes(r.stepType));
    const actions = [...new Map(mine.map((r) => [r.id, r])).values()].map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
    }));
    return {
      key: feature.key,
      label: feature.label,
      actions,
      missing: steps.filter((step) => !mine.some((r) => r.stepType === step)),
      on: actions.length > 0 && actions.every((a) => a.enabled),
    };
  });
}
