/**
 * Game effects (docs/features/game-effects.md): the shape of an effect, and turning an effect's command
 * templates into real commands. Shared by core (which builds every command), the connectors and the
 * dashboard. Nothing here touches the network or the database.
 *
 * Viewer input only reaches a command as a typed value that passes checkValue(), and it is checked
 * again when the command is built. Names and messages of viewers are not available to templates.
 */
import { ALLOWED_GAME_KEYS, MAX_KEY_HOLD_MS } from './game-keys.js';
import type { UserLevel } from './types.js';

export type GameConnector = 'minecraft' | 'rcon' | 'mod' | 'keys';
export const GAME_CONNECTORS: GameConnector[] = ['minecraft', 'rcon', 'mod', 'keys'];

export type EffectKind = 'good' | 'bad' | 'neutral';

/** Levels an effect can ask for. No 'follower': no platform tells us that on a chat message. */
export const EFFECT_LEVELS: UserLevel[] = [
  'everyone',
  'subscriber',
  'vip',
  'moderator',
  'broadcaster',
];

/** `by: 'streamer'` values are set on the effect in the dashboard and cannot be picked by viewers. */
export type EffectParam = { name: string; label: string; by: 'viewer' | 'streamer' } & (
  | { type: 'choice'; options: string[]; default: string }
  | { type: 'int'; min: number; max: number; default: number }
  | { type: 'player'; default: string }
);

/** The expected reply for "anything but an error", for own effects without one (game-console.ts). */
export const ANY_REPLY = '.';

/** `ok` is a regular expression: the reply that proves the command worked. */
export interface ConsoleCommand {
  run: string;
  ok: string;
}

/** Reads something from the game first; its named groups can be used in `run` and `undo`. */
export interface CaptureCommand {
  run: string;
  /** Asked instead when `run` gives no usable reply, for a game that renamed the command. */
  or?: string;
  pattern: string;
}

export interface KeyPress {
  key: string;
  /** How long to hold. Left out = the whole length of the effect. */
  holdMs?: number;
  times?: number;
  gapMs?: number;
}

export interface EffectDefinition {
  params?: EffectParam[];
  capture?: CaptureCommand;
  run?: ConsoleCommand[];
  undo?: ConsoleCommand[];
  keys?: KeyPress[];
  /** Effect name in the mod's own list. */
  mod?: string;
  /** Picks one of these effects of the same game when it starts. */
  random?: string[];
  /** Timed effects in the same group wait for each other. Default: the effect's own key. */
  group?: string;
}

export interface PackEffect {
  key: string;
  name: string;
  description: string;
  kind: EffectKind;
  /** 0 = instant, nothing to undo. */
  durationSeconds: number;
  pricePoints: number;
  cooldownSeconds: number;
  definition: EffectDefinition;
}

export interface GamePack {
  id: string;
  name: string;
  connector: GameConnector;
  /** Rule for a player name in this game. */
  playerPattern: string;
  playerHelp: string;
  /** False when effects do not name a player, so none has to be filled in. */
  needsPlayer: boolean;
  note?: string;
  effects: PackEffect[];
}

export type EffectValues = Record<string, string | number>;

const VALUE_RE = /^-?[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/;
const PLACEHOLDER_RE = /\{([a-z][a-z_]*)\}/g;
const MAX_COMMAND_LENGTH = 1000;
/** Always available to templates, next to an effect's own params and captured values. */
const BUILTIN_PLACEHOLDERS = ['player', 'seconds', 'ticks', 'request'];

export class EffectValueError extends Error {}

export function isPlayerName(name: unknown, pattern: string): name is string {
  // Anchored here as well, so a pattern without ^ and $ cannot let half a name through.
  return typeof name === 'string' && new RegExp(`^(?:${pattern})$`).test(name) && isSafe(name);
}

function isSafe(value: string): boolean {
  return VALUE_RE.test(value);
}

/** The one gate for a value, whoever it came from. Throws with a text that can be shown in chat. */
export function checkValue(
  param: EffectParam,
  raw: unknown,
  playerPattern: string,
): string | number {
  switch (param.type) {
    case 'choice': {
      const wanted = normalizeEffectText(String(raw));
      const found = param.options.find((o) => normalizeEffectText(o) === wanted);
      if (!found || !isSafe(found)) {
        throw new EffectValueError(`${param.label}: pick one of ${param.options.join(', ')}`);
      }
      return found;
    }
    case 'int': {
      const n = typeof raw === 'number' ? raw : /^\d{1,9}$/.test(String(raw)) ? Number(raw) : NaN;
      if (!Number.isInteger(n) || n < param.min || n > param.max) {
        throw new EffectValueError(`${param.label}: a number from ${param.min} to ${param.max}`);
      }
      return n;
    }
    case 'player': {
      if (!isPlayerName(raw, playerPattern)) {
        throw new EffectValueError(`${param.label}: that is not a valid player name`);
      }
      return raw;
    }
  }
}

/** Fills every param: what the viewer picked, else the streamer's own value, else the default. */
export function resolveValues(
  params: EffectParam[],
  picked: Record<string, unknown>,
  streamer: Record<string, unknown>,
  playerPattern: string,
): EffectValues {
  const values: EffectValues = {};
  for (const param of params) {
    const own = streamer[param.name] ?? param.default;
    const raw = param.by === 'viewer' ? (picked[param.name] ?? own) : own;
    values[param.name] = checkValue(param, raw, playerPattern);
  }
  return values;
}

/** "Night Vision", "night_vision" and "nightvision" are the same thing in chat. */
export function normalizeEffectText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Replaces `{name}` placeholders. Every value must be a plain word or number; anything else throws,
 * so quotes, spaces, separators and line breaks can never be added to a command by a value. */
export function renderCommand(template: string, values: EffectValues): string {
  const out = template.replace(PLACEHOLDER_RE, (_all, name: string) => {
    const value = values[name];
    if (value === undefined) throw new EffectValueError(`unknown value {${name}}`);
    const text = String(value);
    if (!isSafe(text)) throw new EffectValueError(`value {${name}} is not allowed`);
    return text;
  });
  const hasControlChars = [...out].some((c) => (c.codePointAt(0) ?? 0) < 32);
  if (hasControlChars || out.length > MAX_COMMAND_LENGTH) {
    throw new EffectValueError('the command is too long or has a line break');
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** The same limits the helper itself keeps (key-helper.ts), so nobody pays for what it refuses. */
function keysProblem(keys: KeyPress[], durationSeconds: number): string | null {
  if (keys.length === 0 || keys.length > 10) return '1 to 10 keys';
  const longest = MAX_KEY_HOLD_MS / 1000;
  for (const { key, holdMs, times = 1, gapMs = 100 } of keys) {
    if (!ALLOWED_GAME_KEYS.includes(key)) return `the key "${key}" is not allowed`;
    const hold = holdMs ?? durationSeconds * 1000;
    if (!(hold >= 20)) return `say how long to hold "${key}", or give the effect a length`;
    if (hold > MAX_KEY_HOLD_MS) return `a key can be held for ${longest} seconds at most`;
    if (!Number.isInteger(times) || times < 1 || times > 20) return 'a key 1 to 20 times';
    if (!(gapMs >= 20 && gapMs <= 5000))
      return 'a pause of 20 to 5000 milliseconds between presses';
  }
  return null;
}

const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

/** Checks a definition written in the dashboard or sent by a mod. Returns what is wrong, or null. */
export function definitionProblem(
  definition: EffectDefinition,
  connector: GameConnector,
  durationSeconds: number,
): string | null {
  const params = definition.params ?? [];
  if (params.length > 5) return 'at most 5 values';
  const names = new Set<string>(BUILTIN_PLACEHOLDERS);
  for (const p of params) {
    if (!KEY_RE.test(p.name) || names.has(p.name)) return `value name "${p.name}" is not usable`;
    names.add(p.name);
    if (p.type === 'choice') {
      if (!Array.isArray(p.options) || p.options.length === 0 || p.options.length > 50) {
        return `${p.name}: 1 to 50 options`;
      }
      if (!p.options.every((o) => typeof o === 'string' && isSafe(o))) {
        return `${p.name}: options may only use letters, numbers, _ . : and -`;
      }
      if (!p.options.includes(p.default)) return `${p.name}: the default is not an option`;
    } else if (p.type === 'int') {
      const ok = [p.min, p.max, p.default].every(Number.isInteger);
      if (!ok || p.min > p.max || p.default < p.min || p.default > p.max) {
        return `${p.name}: check the lowest, highest and default number`;
      }
    } else if (p.type !== 'player') {
      return `${(p as { name: string }).name}: unknown type`;
    }
  }
  if (definition.random) return definition.random.length > 0 ? null : 'nothing to pick from';
  if (connector === 'keys') return keysProblem(definition.keys ?? [], durationSeconds);
  if (connector === 'mod') return definition.mod ? null : 'no mod effect given';

  if (!definition.run?.length) return 'no command given';
  if (durationSeconds > 0 && !definition.undo?.length) {
    return 'an effect with a length needs a command that undoes it';
  }
  if (definition.capture) {
    if (!compiles(definition.capture.pattern)) return 'the capture pattern is not valid';
    for (const m of definition.capture.pattern.matchAll(/\(\?<([a-z][a-z_]*)>/g)) names.add(m[1]);
  }
  const commands = [...definition.run, ...(definition.undo ?? [])];
  if (commands.length > 20) return 'at most 20 commands';
  for (const command of commands) {
    if (!command.run.trim()) return 'a command is empty';
    if (!command.ok || !compiles(command.ok))
      return `"${command.run}" needs a valid expected reply`;
    const unknown = placeholders(command.run).find((n) => !names.has(n));
    if (unknown) return `"${command.run}" uses {${unknown}}, which is not a value of this effect`;
  }
  return null;
}

/** Finds the effect at the start of a viewer's words and returns the words that are left.
 * The longest match wins, so "night vision" is not read as "night". */
export function matchEffect<T extends { key: string; name: string }>(
  words: string[],
  effects: T[],
): { effect: T; rest: string[] } | null {
  for (let n = Math.min(words.length, 5); n > 0; n--) {
    const wanted = normalizeEffectText(words.slice(0, n).join(''));
    if (!wanted) continue;
    const effect = effects.find(
      (e) => normalizeEffectText(e.key) === wanted || normalizeEffectText(e.name) === wanted,
    );
    if (effect) return { effect, rest: words.slice(n) };
  }
  return null;
}

/** Reads a viewer's remaining words as values, in the order the effect lists them. */
export function pickValues(
  params: EffectParam[],
  words: string[],
  playerPattern: string,
): Record<string, string | number> {
  const picked: Record<string, string | number> = {};
  const open = params.filter((p) => p.by === 'viewer');
  for (const [i, param] of open.entries()) {
    if (words[i] === undefined) break;
    picked[param.name] = checkValue(param, words[i], playerPattern);
  }
  return picked;
}
