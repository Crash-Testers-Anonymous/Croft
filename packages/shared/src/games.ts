/**
 * The points games (prize wheel, boss fight, heist, slots, fishing and the guessing games): ids,
 * overlay names and the settings each game has. One definition drives core's validation, the
 * overlays service's snapshots and the dashboard's forms.
 *
 * Points are play money with no cash value. Every game is off until a streamer switches it on.
 */
import { THEME } from './theme.js';

export const GAME_IDS = [
  'wheel',
  'boss',
  'heist',
  'slots',
  'fishing',
  'word',
  'trivia',
  'emote',
  'pokemon',
] as const;

export type GameId = (typeof GAME_IDS)[number];

/** Only one round per lane can be on screen at a time; the guessing games share one, so
 * `!guess` always has exactly one target. Slots and fishing have no rounds. */
export type GameLane = 'wheel' | 'boss' | 'heist' | 'guess';

export interface GameSettingField {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
}

export interface GameDef {
  title: string;
  summary: string;
  lane: GameLane | null;
  overlay: string;
  /** The starter commands (keys of STARTER_COMMANDS) that belong to this game. */
  commands: string[];
  fields: GameSettingField[];
}

const field = (
  key: string,
  label: string,
  fallback: number,
  min: number,
  max: number,
): GameSettingField => ({ key, label, default: fallback, min, max });

/** Per-viewer limits, on every game. */
const limits = (cooldownSeconds: number, maxPerHour: number): GameSettingField[] => [
  field('cooldownSeconds', 'Cooldown per viewer (seconds)', cooldownSeconds, 0, 3600),
  field('maxPerHour', 'Plays per viewer per hour (0 = no limit)', maxPerHour, 0, 10_000),
];

export const GAMES: Record<GameId, GameDef> = {
  wheel: {
    title: 'Prize wheel',
    summary: 'Spin a weighted wheel of your own prizes, or of everyone in the open raffle.',
    lane: 'wheel',
    overlay: 'wheel',
    commands: ['spin'],
    fields: [field('spinSeconds', 'Spin length (seconds)', 8, 3, 30), ...limits(0, 0)],
  },
  boss: {
    title: 'Boss fight',
    summary: 'Chat attacks a boss with a health bar. Beat it in time to share the reward.',
    lane: 'boss',
    overlay: 'boss',
    commands: ['boss', 'attack'],
    fields: [
      field('bossHp', 'Boss health', 1000, 10, 10_000_000),
      field('minDamage', 'Lowest damage per attack', 10, 1, 100_000),
      field('maxDamage', 'Highest damage per attack', 40, 1, 100_000),
      field(
        'attackCost',
        'Points per attack (refunded if the boss escapes; a win returns at most 95% of it)',
        0,
        0,
        1_000_000,
      ),
      field('rewardPool', 'Points shared by the attackers on a win', 1000, 0, 10_000_000),
      field('fightSeconds', 'Time limit (seconds)', 180, 20, 1800),
      field('restSeconds', 'Rest between fights (seconds)', 60, 0, 86_400),
      ...limits(5, 0),
    ],
  },
  heist: {
    title: 'Heist',
    summary: 'Viewers stake points to join a crew; random events decide who gets away.',
    lane: 'heist',
    overlay: 'heist',
    commands: ['heist'],
    fields: [
      field('minBet', 'Smallest stake', 10, 1, 1_000_000),
      field('maxBet', 'Largest stake', 500, 1, 1_000_000),
      field('joinSeconds', 'Time to join (seconds)', 60, 10, 600),
      field('minCrew', 'Smallest crew (else refunded)', 2, 1, 50),
      field(
        'successPercent',
        'Base chance to escape (%, capped so stakes return at most 95%)',
        45,
        1,
        95,
      ),
      field('payoutPercent', 'Payout for escaping (% of stake)', 180, 100, 1000),
      field('restSeconds', 'Rest between heists (seconds)', 300, 0, 86_400),
      ...limits(0, 0),
    ],
  },
  slots: {
    title: 'Slots',
    summary: 'Viewers bet points on three reels.',
    lane: null,
    overlay: 'slots',
    commands: ['slots'],
    fields: [
      field('minBet', 'Smallest bet', 5, 1, 1_000_000),
      field('maxBet', 'Largest bet', 250, 1, 1_000_000),
      ...limits(15, 60),
    ],
  },
  fishing: {
    title: 'Fishing',
    summary: 'Viewers pay for bait and cast; the catch is worth points.',
    lane: null,
    overlay: 'fishing',
    commands: ['fish'],
    fields: [field('cost', 'Points per cast', 10, 1, 1_000_000), ...limits(30, 60)],
  },
  word: {
    title: 'Word game',
    summary: 'Chat solves a five-letter word together.',
    lane: 'guess',
    overlay: 'word-game',
    commands: ['wordgame', 'guess'],
    fields: [
      field('reward', 'Points for solving it', 100, 0, 1_000_000),
      field('maxRows', 'Guesses before the word is lost', 8, 3, 15),
      field('roundSeconds', 'Time limit (seconds)', 300, 30, 3600),
      ...limits(10, 0),
    ],
  },
  trivia: {
    title: 'Trivia',
    summary: 'A multiple-choice question; the first right answer wins.',
    lane: 'guess',
    overlay: 'trivia',
    commands: ['trivia', 'guess'],
    fields: [
      field('reward', 'Points for the first right answer', 50, 0, 1_000_000),
      field('roundSeconds', 'Time limit (seconds)', 30, 10, 600),
      ...limits(0, 0),
    ],
  },
  emote: {
    title: 'Guess the emote',
    summary: 'An emote comes into focus; the first to type its name wins.',
    lane: 'guess',
    overlay: 'guess-emote',
    commands: ['emotegame', 'guess'],
    fields: [
      field('reward', 'Points for the first right answer', 50, 0, 1_000_000),
      field('roundSeconds', 'Time limit (seconds)', 60, 10, 600),
      ...limits(3, 0),
    ],
  },
  pokemon: {
    title: "Who's that Pokémon?",
    summary: 'Guess the Pokémon from its shadow.',
    lane: 'guess',
    overlay: 'whos-that-pokemon',
    commands: ['whosthat', 'guess'],
    fields: [
      field('reward', 'Points for the first right answer', 50, 0, 1_000_000),
      field('roundSeconds', 'Time limit (seconds)', 60, 10, 600),
      field('highestId', 'Highest Pokédex number to use', 1025, 1, 2000),
      ...limits(3, 0),
    ],
  },
};

export interface CustomEmote {
  name: string;
  url: string;
}

export interface GameSettings {
  enabled: boolean;
  /** Every field of the game's definition, always present and within its bounds. */
  values: Record<string, number>;
  /** Guess the emote only: the streamer's own emotes, on top of 7TV and BetterTTV. */
  emotes: CustomEmote[];
}

export const MAX_CUSTOM_EMOTES = 200;

export function isGameId(value: unknown): value is GameId {
  return typeof value === 'string' && (GAME_IDS as readonly string[]).includes(value);
}

/** Merges stored (or submitted) config over the defaults, clamping every number. */
export function resolveGameSettings(
  game: GameId,
  row: { enabled?: boolean; config?: Record<string, unknown> | null } | null | undefined,
): GameSettings {
  const config = row?.config ?? {};
  const values: Record<string, number> = {};
  for (const f of GAMES[game].fields) {
    const raw = config[f.key];
    const n =
      typeof raw === 'number' || (typeof raw === 'string' && raw !== '') ? Number(raw) : NaN;
    values[f.key] = Number.isFinite(n)
      ? Math.min(f.max, Math.max(f.min, Math.floor(n)))
      : f.default;
  }
  const emotes = Array.isArray(config.emotes)
    ? (config.emotes as unknown[])
        .filter(
          (e): e is CustomEmote =>
            !!e &&
            typeof (e as CustomEmote).name === 'string' &&
            typeof (e as CustomEmote).url === 'string',
        )
        .slice(0, MAX_CUSTOM_EMOTES)
    : [];
  return { enabled: row?.enabled === true, values, emotes };
}

// --- Prize wheel ---

export interface WheelEntry {
  label: string;
  weight: number;
  color: string;
  /** Action to run when this entry wins; null falls back to the wheel's own action. */
  actionId: number | null;
}

/** Cycled for entries without a colour of their own. */
export const WHEEL_COLORS = [
  THEME.primary,
  THEME.accent,
  THEME.secondary,
  '#f472b6',
  '#34d399',
  '#fb923c',
];
export const MAX_WHEEL_ENTRIES = 60;
export const MAX_WHEEL_LABEL = 40;
export const WHEEL_SOURCES = ['entries', 'raffle'] as const;
export type WheelSource = (typeof WHEEL_SOURCES)[number];

// --- What the overlay is sent ---

/** Pushed to a game's overlay when its round changes; `game.play` for slots and fishing. */
export const GAME_STATE_EVENT = 'game.state';
export const GAME_PLAY_EVENT = 'game.play';

/** The overlay's view of a round. Only the public `state` column goes out, never `secret`. */
export function publicRound(round: {
  id: number;
  game: string;
  status: string;
  state: Record<string, unknown>;
  endsAt: Date | null;
}): Record<string, unknown> {
  return {
    ...round.state,
    game: round.game,
    roundId: round.id,
    status: round.status,
    endsAt: round.status === 'open' ? (round.endsAt?.toISOString() ?? null) : null,
  };
}

/** No paid play of a points game returns more than this share of the stake on average. */
export const MAX_RETURN = 0.95;

/** A regex pattern that matches this text and nothing longer. */
export const exactPattern = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
