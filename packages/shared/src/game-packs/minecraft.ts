/**
 * Minecraft (Java Edition server), over RCON. Every reply pattern was recorded from a real server;
 * see packages/core/test/game-effects.minecraft.ts. A command for a player who is not online answers
 * with an empty line or "No player/entity was found", which matches no pattern, so the viewer gets
 * their points back.
 */
import type { ConsoleCommand, GamePack, PackEffect } from '../game-effects.js';

/** "Set the time to 1000", and from 26.1 "Set minecraft:overworld to 1000 tick(s)". */
const TIME_SET = '^Set (?:the time|minecraft:\\w+) to';
const HERE = 'execute at {player} run';
/** For commands that change the whole world: only when the player is really there. */
const IF_ONLINE = 'execute if entity {player} run';

function potion(
  key: string,
  name: string,
  description: string,
  kind: 'good' | 'bad',
  effect: string,
  level: number,
  seconds: number,
  price: number,
): PackEffect {
  return {
    key,
    name,
    description,
    kind,
    durationSeconds: seconds,
    pricePoints: price,
    cooldownSeconds: 60,
    definition: {
      group: effect,
      run: [
        {
          run: `effect give {player} minecraft:${effect} {seconds} ${level}`,
          ok: '^Applied effect',
        },
      ],
      // Already gone (milk, death) or the player left: the game counts the time down itself.
      undo: [
        {
          run: `effect clear {player} minecraft:${effect}`,
          ok: "^Removed effect|doesn't have the requested effect|^No entity was found",
        },
      ],
    },
  };
}

const say = (sound: string): ConsoleCommand => ({
  run: `${HERE} playsound minecraft:${sound} master {player}`,
  ok: '^Played sound',
});

export const MINECRAFT_PACK: GamePack = {
  id: 'minecraft',
  name: 'Minecraft',
  connector: 'minecraft',
  playerPattern: '[A-Za-z0-9_]{3,16}',
  playerHelp: '3 to 16 letters, numbers or _ (your Minecraft name)',
  needsPlayer: true,
  note: 'Java Edition server with RCON on. Set the server up under Integrations → Minecraft. A single-player world has no console: open it with a server, or use a mod with the mod link.',
  effects: [
    // --- Mobs ---
    {
      key: 'mob',
      name: 'Spawn mob',
      description: 'Monsters appear next to the player. They stay until somebody deals with them.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 300,
      cooldownSeconds: 30,
      definition: {
        params: [
          {
            name: 'mob',
            label: 'Mob',
            by: 'viewer',
            type: 'choice',
            options: [
              'zombie',
              'skeleton',
              'creeper',
              'spider',
              'witch',
              'slime',
              'enderman',
              'silverfish',
            ],
            default: 'zombie',
          },
        ],
        run: [{ run: `${HERE} summon minecraft:{mob} ~2 ~ ~2`, ok: '^Summoned new' }],
      },
    },
    {
      key: 'mob_visit',
      name: 'Mob visit',
      description: 'Three zombies that disappear again when the time is up.',
      kind: 'bad',
      durationSeconds: 60,
      pricePoints: 400,
      cooldownSeconds: 120,
      definition: {
        // "No entity was found" can also mean that the chunk is not loaded. So every zombie carries an
        // invisible marker that stays behind when it dies: only killing the two (or the marker)
        // proves that this zombie is gone. Until then the undo is tried again.
        run: ['~3 ~ ~', '~-3 ~ ~', '~ ~ ~3'].map((at, i) => ({
          run: `${HERE} summon minecraft:zombie ${at} {Tags:["croft_{request}_${i}"],Passengers:[{id:"minecraft:marker",Tags:["croft_{request}_${i}"]}]}`,
          ok: '^Summoned new',
        })),
        undo: [0, 1, 2].map((i) => ({ run: `kill @e[tag=croft_{request}_${i}]`, ok: '^Killed' })),
      },
    },
    {
      key: 'friend',
      name: 'Animal friend',
      description: 'A friendly animal appears next to the player.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 100,
      cooldownSeconds: 30,
      definition: {
        params: [
          {
            name: 'animal',
            label: 'Animal',
            by: 'viewer',
            type: 'choice',
            options: ['cat', 'wolf', 'chicken', 'cow', 'pig', 'sheep', 'rabbit', 'fox', 'parrot'],
            default: 'cat',
          },
        ],
        run: [{ run: `${HERE} summon minecraft:{animal} ~1 ~ ~1`, ok: '^Summoned new' }],
      },
    },
    // --- Items ---
    {
      key: 'give_item',
      name: 'Give item',
      description: 'Something useful for the inventory.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 250,
      cooldownSeconds: 30,
      definition: {
        params: [
          {
            name: 'item',
            label: 'Item',
            by: 'viewer',
            type: 'choice',
            options: [
              'bread',
              'cooked_beef',
              'golden_apple',
              'torch',
              'arrow',
              'iron_ingot',
              'diamond',
              'ender_pearl',
              'cobblestone',
            ],
            default: 'bread',
          },
          {
            name: 'count',
            label: 'How many',
            by: 'streamer',
            type: 'int',
            min: 1,
            max: 64,
            default: 3,
          },
        ],
        run: [{ run: 'give {player} minecraft:{item} {count}', ok: '^Gave \\d+' }],
      },
    },
    {
      key: 'take_item',
      name: 'Take item',
      description: 'Takes some of one item away. Points come back when there is none.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 350,
      cooldownSeconds: 60,
      definition: {
        params: [
          {
            name: 'item',
            label: 'Item',
            by: 'viewer',
            type: 'choice',
            options: [
              'bread',
              'cooked_beef',
              'torch',
              'arrow',
              'iron_ingot',
              'diamond',
              'cobblestone',
              'dirt',
            ],
            default: 'dirt',
          },
          {
            name: 'count',
            label: 'How many',
            by: 'streamer',
            type: 'int',
            min: 1,
            max: 64,
            default: 5,
          },
        ],
        run: [{ run: 'clear {player} minecraft:{item} {count}', ok: '^Removed \\d+ item' }],
      },
    },
    // --- Potion effects ---
    potion('speed', 'Speed', 'Runs faster.', 'good', 'speed', 1, 60, 150),
    potion('strength', 'Strength', 'Hits harder.', 'good', 'strength', 1, 60, 200),
    potion('regeneration', 'Regeneration', 'Heals over time.', 'good', 'regeneration', 1, 20, 200),
    potion(
      'night_vision',
      'Night vision',
      'Sees in the dark.',
      'good',
      'night_vision',
      0,
      120,
      100,
    ),
    potion('jump_boost', 'Jump boost', 'Jumps very high.', 'good', 'jump_boost', 4, 45, 150),
    potion('slowness', 'Slowness', 'Walks through glue.', 'bad', 'slowness', 2, 30, 200),
    potion('blindness', 'Blindness', 'Sees almost nothing.', 'bad', 'blindness', 0, 20, 300),
    potion('nausea', 'Nausea', 'The screen wobbles.', 'bad', 'nausea', 0, 15, 250),
    potion(
      'levitation',
      'Levitation',
      'Floats up, then comes down.',
      'bad',
      'levitation',
      1,
      8,
      400,
    ),
    potion(
      'poison',
      'Poison',
      'Loses hearts, but never the last one.',
      'bad',
      'poison',
      0,
      15,
      350,
    ),
    // --- Weather and time ---
    {
      key: 'thunderstorm',
      name: 'Thunderstorm',
      description: 'Rain and thunder, then clear sky again.',
      kind: 'bad',
      durationSeconds: 90,
      pricePoints: 200,
      cooldownSeconds: 180,
      definition: {
        group: 'weather',
        run: [{ run: `${IF_ONLINE} weather thunder {seconds}s`, ok: '^Set the weather' }],
        undo: [{ run: 'weather clear', ok: '^Set the weather' }],
      },
    },
    {
      key: 'clear_sky',
      name: 'Clear sky',
      description: 'Stops the rain.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 100,
      cooldownSeconds: 60,
      definition: {
        group: 'weather',
        run: [{ run: `${IF_ONLINE} weather clear`, ok: '^Set the weather' }],
      },
    },
    {
      key: 'midnight',
      name: 'Midnight',
      description: 'It is suddenly night. Afterwards the clock goes back to where it was.',
      kind: 'bad',
      durationSeconds: 60,
      pricePoints: 250,
      cooldownSeconds: 180,
      definition: {
        group: 'time',
        // 26.1 and newer have clocks; before that there was only the time of day.
        capture: {
          run: 'time query time',
          or: 'time query daytime',
          pattern: '(?:time is|is at) (?<clock>\\d+)',
        },
        run: [{ run: `${IF_ONLINE} time set midnight`, ok: TIME_SET }],
        undo: [{ run: 'time set {clock}', ok: TIME_SET }],
      },
    },
    {
      key: 'sunrise',
      name: 'Sunrise',
      description: 'Makes it day.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 150,
      cooldownSeconds: 120,
      definition: {
        group: 'time',
        run: [{ run: `${IF_ONLINE} time set day`, ok: TIME_SET }],
      },
    },
    // --- Teleport ---
    {
      key: 'teleport',
      name: 'Random teleport',
      description: 'Puts the player down somewhere nearby.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 500,
      cooldownSeconds: 180,
      definition: {
        params: [
          {
            name: 'distance',
            label: 'Furthest distance in blocks',
            by: 'streamer',
            type: 'int',
            min: 10,
            max: 1000,
            default: 60,
          },
        ],
        run: [
          { run: `${HERE} spreadplayers ~ ~ 0 {distance} false {player}`, ok: '^Spread 1' },
          say('entity.enderman.teleport'),
        ],
      },
    },
    {
      key: 'sky_trip',
      name: 'Sky trip',
      description: 'Straight up into the air, with a soft landing.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 450,
      cooldownSeconds: 180,
      definition: {
        run: [
          { run: 'effect give {player} minecraft:slow_falling 25 0', ok: '^Applied effect' },
          { run: 'execute as {player} at @s run tp @s ~ ~40 ~', ok: '^Teleported' },
        ],
      },
    },
    // --- Surprises ---
    {
      key: 'heal',
      name: 'Full health',
      description: 'All hearts and food back.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 300,
      cooldownSeconds: 120,
      definition: {
        run: [
          { run: 'effect give {player} minecraft:instant_health 1 4', ok: '^Applied effect' },
          { run: 'effect give {player} minecraft:saturation 1 9', ok: '^Applied effect' },
        ],
      },
    },
    {
      key: 'fake_creeper',
      name: 'Creeper sound',
      description: 'Only the hiss. Nothing explodes.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 100,
      cooldownSeconds: 45,
      definition: { run: [say('entity.creeper.primed')] },
    },
    {
      key: 'good_surprise',
      name: 'Good surprise',
      description: 'Something nice, picked at random.',
      kind: 'good',
      durationSeconds: 0,
      pricePoints: 150,
      cooldownSeconds: 30,
      definition: {
        random: ['heal', 'give_item', 'friend', 'speed', 'regeneration', 'jump_boost'],
      },
    },
    {
      key: 'bad_surprise',
      name: 'Bad surprise',
      description: 'Something nasty, picked at random.',
      kind: 'bad',
      durationSeconds: 0,
      pricePoints: 200,
      cooldownSeconds: 30,
      definition: {
        random: ['mob', 'mob_visit', 'slowness', 'nausea', 'sky_trip', 'fake_creeper', 'poison'],
      },
    },
    {
      key: 'surprise',
      name: 'Surprise',
      description: 'Good or bad? Nobody knows.',
      kind: 'neutral',
      durationSeconds: 0,
      pricePoints: 100,
      cooldownSeconds: 30,
      definition: {
        random: [
          'heal',
          'give_item',
          'friend',
          'speed',
          'mob',
          'slowness',
          'fake_creeper',
          'sky_trip',
        ],
      },
    },
  ],
};
