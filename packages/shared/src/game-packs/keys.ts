/**
 * Single-player games without a console or a mod: the key press helper in the desktop overlay app
 * presses one of the game's standard keys. Change the keys in the effect if you changed them in the
 * game.
 */
import type { EffectKind, GamePack, KeyPress, PackEffect } from '../game-effects.js';

function keys(
  key: string,
  name: string,
  description: string,
  kind: EffectKind,
  press: KeyPress[],
  durationSeconds: number,
  pricePoints: number,
): PackEffect {
  // One at a time: two effects that hold keys at once would fight each other.
  const definition = { keys: press, group: 'keys' };
  return {
    key,
    name,
    description,
    kind,
    durationSeconds,
    pricePoints,
    cooldownSeconds: 30,
    definition,
  };
}

const base = {
  connector: 'keys' as const,
  playerPattern: '[A-Za-z0-9_]{1,32}',
  playerHelp: 'not needed',
  needsPlayer: false,
};

export const CELESTE_PACK: GamePack = {
  ...base,
  id: 'celeste',
  name: 'Celeste',
  note: 'Uses the standard keyboard keys (C jump, X dash, Z grab). Needs the key press helper in the StreamTool Overlay desktop app.',
  effects: [
    keys('jump', 'Jump', 'One jump, now.', 'bad', [{ key: 'c', holdMs: 200 }], 0, 50),
    keys('dash', 'Dash', 'One dash, now.', 'bad', [{ key: 'x', holdMs: 100 }], 0, 100),
    keys(
      'sticky_hands',
      'Sticky hands',
      'Keeps holding on to walls.',
      'neutral',
      [{ key: 'z' }],
      5,
      100,
    ),
    keys('go_left', 'Go left', 'Pulls to the left.', 'bad', [{ key: 'left' }], 2, 150),
    keys(
      'bunny',
      'Bunny',
      'Five jumps in a row.',
      'bad',
      [{ key: 'c', holdMs: 120, times: 5, gapMs: 350 }],
      0,
      200,
    ),
  ],
};

export const STARDEW_PACK: GamePack = {
  ...base,
  id: 'stardew-valley',
  name: 'Stardew Valley',
  note: 'Uses the standard keyboard keys, for single player. Needs the key press helper in the StreamTool Overlay desktop app.',
  effects: [
    keys(
      'open_map',
      'Look at the map',
      'Opens the map.',
      'neutral',
      [{ key: 'm', holdMs: 80 }],
      0,
      50,
    ),
    keys(
      'open_journal',
      'Read the journal',
      'Opens the journal.',
      'neutral',
      [{ key: 'f', holdMs: 80 }],
      0,
      50,
    ),
    keys(
      'wrong_tool',
      'Wrong tool',
      'Switches to another tool.',
      'bad',
      [{ key: '5', holdMs: 80 }],
      0,
      75,
    ),
    keys('walk_up', 'Go north', 'Walks up by itself.', 'bad', [{ key: 'w' }], 3, 100),
    keys('walk_down', 'Go south', 'Walks down by itself.', 'bad', [{ key: 's' }], 3, 100),
  ],
};
