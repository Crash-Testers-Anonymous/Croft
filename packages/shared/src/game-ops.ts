/**
 * One operation on a game (or on a Twitch redemption), sent by core and carried out by a connector in
 * another service. Commands on Redis pub/sub are fire and forget, so this adds what money needs:
 *
 *  - claim: whoever does `SET NX` on the operation id first owns it. A connector claims before it
 *    touches the game; core claims when it gives up waiting. So an operation runs at most once, and
 *    never after core has given the points back.
 *  - result: stored in Redis and announced, so core still finds it after a restart.
 */
import type { Redis } from 'ioredis';
import type {
  CaptureCommand,
  ConsoleCommand,
  EffectValues,
  GameConnector,
  KeyPress,
} from './game-effects.js';

export const GAME_OP_COMMAND = 'game.op';
export const REDEMPTION_OP_COMMAND = 'twitch.redemption.update';
export const GAME_OP_RESULTS_CHANNEL = 'streamtool:game-ops:results';
const KEEP_SECONDS = 24 * 60 * 60;

export type GameOpPhase = 'check' | 'capture' | 'apply' | 'undo';

export interface GameOp {
  opId: string;
  phase: GameOpPhase;
  connector: GameConnector;
  gameId: number;
  /** Which RCON server, for the generic console connector. */
  ref?: string;
  requestId?: number;
  commands?: ConsoleCommand[];
  captures?: CaptureCommand[];
  keys?: KeyPress[];
  mod?: { effect: string; values: EffectValues; players: string[] };
  seconds?: number;
}

export interface GameOpResult {
  opId: string;
  ok: boolean;
  error?: string;
  /** True when part of it may have happened, so it has to be undone. */
  touched?: boolean;
  /** The commands that did work, so an undo that is tried again only repeats the others. */
  confirmed?: string[];
  /** One set of captured values per capture command. */
  values?: Array<Record<string, string>>;
}

const claimKey = (opId: string) => `streamtool:game-ops:claim:${opId}`;
const resultKey = (opId: string) => `streamtool:game-ops:result:${opId}`;

export async function claimGameOp(redis: Redis, opId: string, owner: string): Promise<boolean> {
  return (await redis.set(claimKey(opId), owner, 'EX', KEEP_SECONDS, 'NX')) === 'OK';
}

export async function readGameOpResult(redis: Redis, opId: string): Promise<GameOpResult | null> {
  const raw = await redis.get(resultKey(opId));
  return raw ? (JSON.parse(raw) as GameOpResult) : null;
}

/** Claims, runs and reports one operation. A thrown error counts as "may have happened". */
export async function runGameOp(
  redis: Redis,
  opId: string,
  owner: string,
  run: () => Promise<Omit<GameOpResult, 'opId'>>,
): Promise<void> {
  if (!(await claimGameOp(redis, opId, owner))) return;
  let result: GameOpResult;
  try {
    result = { opId, ...(await run()) };
  } catch (err) {
    result = { opId, ok: false, touched: true, error: (err as Error).message };
  }
  await redis.set(resultKey(opId), JSON.stringify(result), 'EX', KEEP_SECONDS);
  await redis.publish(GAME_OP_RESULTS_CHANNEL, opId);
}
