/**
 * Turns an effect definition into the operations a connector carries out. Pure: the same input gives
 * the same commands, so it can be done again after a restart.
 */
import {
  type CaptureCommand,
  type ConsoleCommand,
  type EffectDefinition,
  type EffectValues,
  type GameOp,
  isPlayerName,
  renderCommand,
} from '@streamtool/shared';

export interface BuildInput {
  definition: EffectDefinition;
  values: EffectValues;
  players: string[];
  playerPattern: string;
  seconds: number;
  requestId: number;
  target: Pick<GameOp, 'connector' | 'gameId' | 'ref'>;
}

type OpBody = Omit<GameOp, 'opId' | 'phase'>;

function valuesFor(input: BuildInput, player: string | undefined): EffectValues {
  const values: EffectValues = {
    ...input.values,
    seconds: input.seconds,
    ticks: input.seconds * 20,
    request: input.requestId,
  };
  if (player !== undefined) {
    if (!isPlayerName(player, input.playerPattern)) throw new Error('the player name is not valid');
    values.player = player;
  }
  return values;
}

/** Undefined stands for "no player": the commands run once. */
function targets(input: BuildInput): Array<string | undefined> {
  return input.players.length > 0 ? input.players : [undefined];
}

function unique<T extends { run: string }>(commands: T[]): T[] {
  return [...new Map(commands.map((c) => [c.run, c])).values()];
}

/** Commands that read the game first, one per player unless it is about the world. */
export function captureCommands(input: BuildInput): CaptureCommand[] {
  const { capture } = input.definition;
  if (!capture) return [];
  return unique(
    targets(input).map((p) => ({
      run: renderCommand(capture.run, valuesFor(input, p)),
      ...(capture.or ? { or: renderCommand(capture.or, valuesFor(input, p)) } : {}),
      pattern: capture.pattern,
    })),
  );
}

function render(
  commands: ConsoleCommand[] | undefined,
  input: BuildInput,
  captured: Array<Record<string, string>>,
): ConsoleCommand[] {
  return targets(input).flatMap((player, i) =>
    (commands ?? []).map((c) => ({
      run: renderCommand(c.run, { ...valuesFor(input, player), ...(captured[i] ?? captured[0]) }),
      ok: c.ok,
    })),
  );
}

/** The operation that starts the effect, and the one that ends it (null for an instant effect). */
export function buildOperations(
  input: BuildInput,
  captured: Array<Record<string, string>> = [],
): { apply: OpBody; undo: OpBody | null } {
  const { definition, seconds, requestId, target } = input;
  const base = { ...target, requestId, seconds };
  if (definition.keys) {
    const keys = definition.keys.map((k) => ({ ...k, holdMs: k.holdMs ?? seconds * 1000 }));
    // The helper lets go by itself; the undo makes sure of it.
    return { apply: { ...base, keys }, undo: seconds > 0 ? { ...base } : null };
  }
  if (definition.mod) {
    const mod = { effect: definition.mod, values: input.values, players: input.players };
    return { apply: { ...base, mod }, undo: seconds > 0 ? { ...base, mod } : null };
  }
  const apply = { ...base, commands: render(definition.run, input, captured) };
  if (seconds <= 0 || !definition.undo?.length) return { apply, undo: null };
  return {
    apply,
    undo: { ...base, commands: unique(render(definition.undo, input, captured)) },
  };
}
