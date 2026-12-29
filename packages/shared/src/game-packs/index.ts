/** Every game pack. A new game: one file with a GamePack, and one line here. */
import type { GamePack } from '../game-effects.js';
import { FACTORIO_PACK } from './factorio.js';
import { CELESTE_PACK, STARDEW_PACK } from './keys.js';
import { MINECRAFT_PACK } from './minecraft.js';

const OWN_PLAYER_RULE = {
  playerPattern: '[A-Za-z0-9_.-]{1,32}',
  playerHelp: 'letters, numbers, _ . and -',
  needsPlayer: false,
  effects: [],
};

export const GAME_PACKS: GamePack[] = [
  MINECRAFT_PACK,
  FACTORIO_PACK,
  CELESTE_PACK,
  STARDEW_PACK,
  {
    ...OWN_PLAYER_RULE,
    id: 'own-console',
    name: 'Another game with a server console',
    connector: 'rcon',
    note: 'Set the server up under Integrations → Game server (RCON), then write your own effects. Not for online games with anti-cheat.',
  },
  {
    ...OWN_PLAYER_RULE,
    id: 'own-mod',
    name: 'Another game with a mod',
    connector: 'mod',
    note: 'The mod connects to Croft and brings its own effect list. See docs/develop/game-mod-protocol.md. Not for online games with anti-cheat.',
  },
  {
    ...OWN_PLAYER_RULE,
    id: 'own-keys',
    name: 'Another game with key presses',
    connector: 'keys',
    note: 'Needs the key press helper in the StreamTool Overlay desktop app. Not for online games with anti-cheat.',
  },
];

export function findGamePack(id: string): GamePack | undefined {
  return GAME_PACKS.find((p) => p.id === id);
}
