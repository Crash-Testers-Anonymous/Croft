/** Pure rules behind the control-flow steps (random, action.run) and what a re-run may repeat. */

/** Deepest allowed chain of actions calling actions (shared with points.redeem's linked action). */
export const MAX_ACTION_CHAIN_DEPTH = 5;
/** Ceiling on steps executed by one run, so branches that call actions cannot fan out forever. */
export const MAX_STEPS_PER_RUN = 500;

export interface StepLike {
  stepType: string;
  params?: Record<string, unknown> | null;
}

export interface Branch {
  weight: number;
  label?: string;
  steps: StepLike[];
}

/** Reads a random step's `branches` param; entries without a positive weight never get picked. */
export function parseBranches(raw: unknown): Branch[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const b = (entry ?? {}) as Record<string, unknown>;
    const weight = Number(b.weight ?? 1);
    return {
      weight: Number.isFinite(weight) && weight > 0 ? weight : 0,
      label: typeof b.label === 'string' ? b.label : undefined,
      steps: Array.isArray(b.steps)
        ? (b.steps as unknown[]).filter(
            (s): s is StepLike => typeof (s as StepLike | null)?.stepType === 'string',
          )
        : [],
    };
  });
}

/** Index of the picked branch, or -1 when none has a positive weight. `roll` is in [0, 1). */
export function pickBranch(branches: Branch[], roll: number): number {
  const total = branches.reduce((sum, b) => sum + b.weight, 0);
  if (total <= 0) return -1;
  let remaining = roll * total;
  for (let i = 0; i < branches.length; i++) {
    remaining -= branches[i].weight;
    if (branches[i].weight > 0 && remaining < 0) return i;
  }
  return branches.map((b) => b.weight > 0).lastIndexOf(true);
}

/** Why `target` may not be called from a run whose ancestors (itself included) are `chain`. */
export function refuseCall(chain: number[], depth: number, target: number): string | null {
  if (chain.includes(target)) return `loop: action ${target} is already running in this chain`;
  if (depth >= MAX_ACTION_CHAIN_DEPTH) {
    return `too deep: actions can call actions at most ${MAX_ACTION_CHAIN_DEPTH} levels`;
  }
  return null;
}

/** Every step in a list, including the ones nested inside random branches. */
export function flattenSteps(steps: StepLike[]): StepLike[] {
  return steps.flatMap((step) =>
    step.stepType === 'random'
      ? [step, ...parseBranches(step.params?.branches).flatMap((b) => flattenSteps(b.steps))]
      : [step],
  );
}

/** Steps that move a viewer's points: running them again would charge or pay a second time. */
export const POINT_MOVING_STEPS: ReadonlySet<string> = new Set([
  'points.add',
  'points.subtract',
  'points.redeem',
  'points.give',
  'redeem.command',
  'game.roulette',
  'game.duel',
  'game.duel_accept',
  'raffle.enter',
  'catch.throw',
  'drop.parachute',
  'drop.plinko',
  'avatar.outfit',
  'wheel.spin', // its prize action may pay points
  'boss.attack',
  'heist.join',
  'slots.play',
  'fishing.cast',
  'guess.submit',
  'game.effect',
]);

/** Guards that fire on every chat line; their successful runs would drown the history. */
export const QUIET_STEPS: ReadonlySet<string> = new Set([
  'automod.check',
  'chat.link_guard',
  'game.bingo_mark',
  'avatar.seen',
  'lurk.return',
  'walkon.play',
  'translate.auto',
]);

export function isQuietAction(steps: StepLike[]): boolean {
  return steps.length > 0 && steps.every((s) => QUIET_STEPS.has(s.stepType));
}

/** Dispatch steps whose service reports a failure back into the run's history. */
export const REPORTING_STEPS: ReadonlySet<string> = new Set([
  'obs.command',
  'obs.raw',
  'twitch.marker',
  'twitch.create_clip',
  'moment.mark',
  'soundboard.play',
  'soundboard.stop',
  'soundboard.mute',
]);
