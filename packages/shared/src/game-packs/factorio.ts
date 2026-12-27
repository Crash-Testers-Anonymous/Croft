/**
 * Factorio (multiplayer or headless server), over RCON. Each command runs a short Lua line that
 * prints "croft-ok" when it worked. Lua commands switch achievements off for that save, which the
 * dashboard says before the pack is added.
 */
import type { ConsoleCommand, GamePack } from '../game-effects.js';

const forPlayer = (lua: string): ConsoleCommand => ({
  run: `/silent-command local p=game.get_player("{player}"); if p and p.connected and p.character then ${lua}; rcon.print("croft-ok") end`,
  ok: '^croft-ok',
});
/** The change is on the character, so without one (dead, or not in the game) it waits and is tried
 * again. After a death the new character has the normal values, which this then sets once more. */
const undoPlayer = (lua: string): ConsoleCommand => ({
  run: `/silent-command local p=game.get_player("{player}"); if p and not p.character then rcon.print("waiting for the player to come back") else if p then ${lua} end; rcon.print("croft-ok") end`,
  ok: '^croft-ok',
});
const world = (lua: string): ConsoleCommand => ({
  run: `/silent-command ${lua}; rcon.print("croft-ok")`,
  ok: '^croft-ok',
});

export const FACTORIO_PACK: GamePack = {
  id: 'factorio',
  name: 'Factorio',
  connector: 'rcon',
  playerPattern: '[A-Za-z0-9_.-]{1,60}',
  playerHelp: 'your Factorio name',
  needsPlayer: true,
  note: 'Needs a server started with --rcon-port and --rcon-password. Effects use Lua commands: Factorio switches achievements off for that save.',
  effects: [
    {
      key: 'biters',
      name: 'Biters',
      description: 'A few biters come looking for the player.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 400,
      cooldownSeconds: 120,
      definition: {
        params: [
          {
            name: 'count',
            label: 'How many',
            by: 'streamer',
            type: 'int',
            min: 1,
            max: 30,
            default: 5,
          },
        ],
        run: [
          forPlayer(
            'for i=1,{count} do p.surface.create_entity{name="small-biter",position={p.position.x+15,p.position.y+i},force="enemy"} end',
          ),
        ],
      },
    },
    {
      key: 'fast_legs',
      name: 'Fast legs',
      description: 'Runs twice as fast.',
      kind: 'good',
      durationSeconds: 60,
      pricePoints: 150,
      cooldownSeconds: 90,
      definition: {
        group: 'speed',
        run: [forPlayer('p.character_running_speed_modifier=1')],
        undo: [undoPlayer('p.character_running_speed_modifier=0')],
      },
    },
    {
      key: 'heavy_legs',
      name: 'Heavy legs',
      description: 'Walks at half speed.',
      kind: 'bad',
      durationSeconds: 45,
      pricePoints: 200,
      cooldownSeconds: 90,
      definition: {
        group: 'speed',
        run: [forPlayer('p.character_running_speed_modifier=-0.5')],
        undo: [undoPlayer('p.character_running_speed_modifier=0')],
      },
    },
    {
      key: 'parts',
      name: 'Care package',
      description: 'Items for the inventory.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 200,
      cooldownSeconds: 60,
      definition: {
        params: [
          {
            name: 'item',
            label: 'Item',
            by: 'viewer',
            type: 'choice',
            options: [
              'iron-plate',
              'copper-plate',
              'coal',
              'raw-fish',
              'transport-belt',
              'inserter',
            ],
            default: 'iron-plate',
          },
          {
            name: 'count',
            label: 'How many',
            by: 'streamer',
            type: 'int',
            min: 1,
            max: 200,
            default: 50,
          },
        ],
        run: [forPlayer('p.insert{name="{item}",count={count}}')],
      },
    },
    {
      key: 'lights_out',
      name: 'Lights out',
      description: 'It is night until the time is up.',
      kind: 'bad',
      durationSeconds: 60,
      pricePoints: 250,
      cooldownSeconds: 180,
      definition: {
        group: 'daytime',
        capture: {
          run: '/silent-command rcon.print(string.format("daytime %.4f",game.surfaces[1].daytime))',
          pattern: 'daytime (?<clock>\\d\\.\\d+)',
        },
        run: [world('game.surfaces[1].daytime=0.5 game.surfaces[1].freeze_daytime=true')],
        undo: [world('game.surfaces[1].freeze_daytime=false game.surfaces[1].daytime={clock}')],
      },
    },
  ],
};
