/**
 * The built-in chat commands core ships an action step for (quote system, points
 * balance/give/leaderboard, chat games, !uptime, !followage, !accountage, !commands). Single
 * source of truth for two consumers that must never drift apart:
 *   - packages/db/drizzle's numbered "seed_starter_commands"-style migrations insert these as
 *     real actions/triggers/action_steps rows on first boot (see 0012_seed_starter_commands.sql),
 *     guarded per-command by name so a fresh install gets them automatically and re-running a
 *     migration against an instance that already has some is a no-op. A later addition to this
 *     list needs its own new migration to actually seed it — adding an entry here alone does not
 *     retroactively seed existing instances.
 *   - packages/dashboard's Commands page "Starter commands" section offers the same list as
 *     one-click adds for anyone who deleted one, or whose instance predates a given entry being
 *     added here (and its matching migration).
 */
export const STARTER_COMMANDS: Record<
  string,
  {
    command: string;
    stepType: string;
    label: string;
    /** Defaults to 'everyone' when omitted — set this for a mod-only starter command like !alerts/!permit. */
    minLevel?: 'everyone' | 'moderator';
    /** Defaults to none. */
    cooldownMs?: number;
  }
> = {
  commands: {
    command: 'commands',
    stepType: 'chat.help',
    label: '!commands — lists every enabled command',
  },
  quote: { command: 'quote', stepType: 'quote.command', label: '!quote — quote system' },
  '8ball': { command: '8ball', stepType: 'game.8ball', label: '!8ball — magic 8-ball' },
  balance: {
    command: 'balance',
    stepType: 'points.balance',
    label: '!balance — check your points',
  },
  give: {
    command: 'give',
    stepType: 'points.give',
    label: '!give — gift points to another viewer',
  },
  top: { command: 'top', stepType: 'points.leaderboard', label: '!top — points leaderboard' },
  roulette: {
    command: 'roulette',
    stepType: 'game.roulette',
    label: '!roulette — wager your points',
  },
  raid: {
    command: 'raid',
    stepType: 'game.raid',
    label: '!raid — hype-message-only, chat-initiated',
  },
  duel: {
    command: 'duel',
    stepType: 'game.duel',
    label:
      '!duel <user> <amount> — wager against another viewer; they have 60s to !accept/!decline',
  },
  accept: {
    command: 'accept',
    stepType: 'game.duel_accept',
    label: '!accept — accept a pending !duel challenge against you',
  },
  decline: {
    command: 'decline',
    stepType: 'game.duel_decline',
    label: '!decline — decline a pending !duel challenge against you',
  },
  votekick: {
    command: 'votekick',
    stepType: 'game.votekick',
    label:
      '!votekick <user> — everyone can vote; passing times the target out (threshold/window configurable on Settings)',
  },
  bingo: {
    command: 'bingo',
    stepType: 'game.bingo_mark',
    label: '!bingo <n> — mod-only, marks square <n> on the shared bingo board',
    minLevel: 'moderator',
  },
  bingonew: {
    command: 'bingonew',
    stepType: 'game.bingo_new',
    label: '!bingonew — mod-only, draws a fresh bingo board from your configured phrase pool',
    minLevel: 'moderator',
  },
  uptime: {
    command: 'uptime',
    stepType: 'stream.uptime',
    label: '!uptime — how long the stream has been live',
  },
  followage: {
    command: 'followage',
    stepType: 'stream.followage',
    label: '!followage — how long you (or @user) have followed on Twitch',
  },
  accountage: {
    command: 'accountage',
    stepType: 'stream.accountage',
    label: "!accountage — how old your (or @user's, Twitch only) account is",
  },
  redeem: {
    command: 'redeem',
    stepType: 'redeem.command',
    label: '!redeem — spend points on a Rewards Store item, or list them with no argument',
  },
  songrequest: {
    command: 'songrequest',
    stepType: 'song.request',
    label: "!songrequest — queue a YouTube URL (plays via TTS's queue + the media-request overlay)",
  },
  // song.skip (!skipsong) is deliberately NOT here — every starter command defaults to
  // everyone-permission, and a skip command shouldn't. Wire it up via the Actions/Commands page
  // with a moderator-or-higher trigger permission if you want it.
  alerts: {
    command: 'alerts',
    stepType: 'alerts.toggle',
    label: "!alerts on|off — mod-only, mutes/unmutes the alert-box overlay's popups & FX",
    minLevel: 'moderator',
  },
  permit: {
    command: 'permit',
    stepType: 'permit.grant',
    label: '!permit <user> — mod-only, lets a viewer post one link past the link filter',
    minLevel: 'moderator',
  },
  // chat.link_guard (the enforcement half of !permit) is NOT a starter command — it isn't
  // !command-triggered, it fires on every chat.message. Seeded by its own migration instead;
  // see 0016_seed_alerts_permit_commands.sql.
  command: {
    command: 'command',
    stepType: 'command.manage',
    label:
      '!command add|edit|remove|cooldown|permission|enable|disable — mod-only, manage simple text-reply commands from chat',
    minLevel: 'moderator',
  },
  rafflenew: {
    command: 'rafflenew',
    stepType: 'raffle.create',
    label: '!rafflenew — mod-only, opens a new raffle',
    minLevel: 'moderator',
  },
  raffleend: {
    command: 'raffleend',
    stepType: 'raffle.close',
    label: '!raffleend — mod-only, draws winners and closes the current raffle',
    minLevel: 'moderator',
  },
  rafflecancel: {
    command: 'rafflecancel',
    stepType: 'raffle.cancel',
    label: '!rafflecancel — mod-only, cancels the current raffle',
    minLevel: 'moderator',
  },
  enter: {
    command: 'enter',
    stepType: 'raffle.enter',
    label: '!enter — enter the current raffle',
  },
  pollnew: {
    command: 'pollnew',
    stepType: 'poll.create',
    label: '!pollnew — mod-only, opens a new poll',
    minLevel: 'moderator',
  },
  pollend: {
    command: 'pollend',
    stepType: 'poll.close',
    label: '!pollend — mod-only, closes the current poll and announces results',
    minLevel: 'moderator',
  },
  pollcancel: {
    command: 'pollcancel',
    stepType: 'poll.cancel',
    label: '!pollcancel — mod-only, cancels the current poll',
    minLevel: 'moderator',
  },
  vote: {
    command: 'vote',
    stepType: 'poll.vote',
    label: '!vote <number> — vote in the current poll',
  },
  moment: {
    command: 'moment',
    stepType: 'moment.mark',
    label: '!moment — mod-only, marks this moment: Twitch marker, OBS chapter, replay and clip',
    minLevel: 'moderator',
    cooldownMs: 30_000,
  },
  subathon: {
    command: 'subathon',
    stepType: 'subathon.control',
    label: '!subathon start|pause|resume|add <time>|stop — mod-only, runs the subathon clock',
    minLevel: 'moderator',
  },
  effect: {
    command: 'effect',
    stepType: 'game.effect',
    label:
      '!effect <name> — spend points on a game effect, or list them with no name (does nothing until Game Effects is switched on)',
  },
  pausefx: {
    command: 'pausefx',
    stepType: 'game.effect.pause',
    label: '!pausefx [on|off] — mod-only, pauses all game effects and undoes what is running',
    minLevel: 'moderator',
  },
  countdown: {
    command: 'countdown',
    stepType: 'countdown.control',
    label: '!countdown <time>|off — mod-only, sets the countdown on the stream screens',
    minLevel: 'moderator',
  },
  catch: {
    command: 'catch',
    stepType: 'catch.throw',
    label: '!catch [great|ultra] — spend points on a ball and catch the wild Pokemon',
  },
  pokedex: { command: 'pokedex', stepType: 'catch.pokedex', label: '!pokedex — what you caught' },
  drop: {
    command: 'drop',
    stepType: 'drop.parachute',
    label: '!drop [emote] — parachute down to the target for points',
  },
  jump: { command: 'jump', stepType: 'avatar.jump', label: '!jump — your stream avatar jumps' },
  dance: {
    command: 'dance',
    stepType: 'avatar.dance',
    label: '!dance — your stream avatar dances',
  },
  hug: { command: 'hug', stepType: 'avatar.hug', label: '!hug <name> — hug another avatar' },
  hugs: { command: 'hugs', stepType: 'avatar.hugs', label: '!hugs on|off — allow hugs or not' },
  outfit: {
    command: 'outfit',
    stepType: 'avatar.outfit',
    label: '!outfit [name] — list, buy and wear avatar outfits',
  },
  plinko: {
    command: 'plinko',
    stepType: 'drop.plinko',
    label: '!plinko [emote] — drop through the pegs for points',
  },
  // Points games. Seeded disabled; switching a game on enables its commands.
  spin: {
    command: 'spin',
    stepType: 'wheel.spin',
    label: '!spin [wheel] — mod-only, spins the prize wheel',
    minLevel: 'moderator',
  },
  boss: {
    command: 'boss',
    stepType: 'boss.start',
    label: '!boss [name] — mod-only, starts a boss fight',
    minLevel: 'moderator',
  },
  attack: {
    command: 'attack',
    stepType: 'boss.attack',
    label: '!attack — hit the boss',
  },
  heist: {
    command: 'heist',
    stepType: 'heist.join',
    label: '!heist <points> — start or join a heist',
  },
  slots: {
    command: 'slots',
    stepType: 'slots.play',
    label: '!slots <points> — pull the slot machine',
  },
  fish: {
    command: 'fish',
    stepType: 'fishing.cast',
    label: '!fish — cast a line',
  },
  wordgame: {
    command: 'wordgame',
    stepType: 'word.start',
    label: '!wordgame — mod-only, starts the five-letter word game',
    minLevel: 'moderator',
  },
  trivia: {
    command: 'trivia',
    stepType: 'trivia.start',
    label: '!trivia — mod-only, asks a trivia question',
    minLevel: 'moderator',
  },
  emotegame: {
    command: 'emotegame',
    stepType: 'emote.start',
    label: '!emotegame — mod-only, starts guess the emote',
    minLevel: 'moderator',
  },
  whosthat: {
    command: 'whosthat',
    stepType: 'pokemon.start',
    label: "!whosthat — mod-only, starts who's that Pokémon",
    minLevel: 'moderator',
  },
  guess: {
    command: 'guess',
    stepType: 'guess.submit',
    label: '!guess <answer> — answer the running word, trivia, emote or Pokémon game',
  },
  // --- Twitch tools ---
  pick: {
    command: 'pick',
    stepType: 'raidout.vote',
    label: '!pick <number> — vote on where to raid at the end of the stream',
  },
  panic: {
    command: 'panic',
    stepType: 'panic.command',
    label: '!panic — mod-only, hate raid button (!panic off undoes it)',
    minLevel: 'moderator',
  },
  checkvip: {
    command: 'checkvip',
    stepType: 'vip.check',
    label: '!checkvip [@user] — time left on a temporary VIP',
  },
  kappagen: {
    command: 'kappagen',
    stepType: 'fx.kappagen',
    label: '!kappagen [emotes] — explodes emotes over the screen (emote-fx overlay, 30s cooldown)',
    cooldownMs: 30_000,
  },
  // Viewer features (Viewers page).
  checkin: {
    command: 'checkin',
    stepType: 'checkin.claim',
    label: '!checkin — check in once per stream and build a streak',
  },
  lurk: {
    command: 'lurk',
    stepType: 'lurk.start',
    label: '!lurk — thanks the viewer and lists them as lurking',
  },
  rank: { command: 'rank', stepType: 'rank.show', label: '!rank — your viewer rank' },
  translate: {
    command: 'translate',
    stepType: 'translate.command',
    label: '!translate [to:es] <text> — translate a message (or the last one)',
  },
  light: {
    command: 'light',
    stepType: 'lights.colour',
    label: '!light <colour> — set the room lights for a moment',
  },
  song: {
    command: 'song',
    stepType: 'song.current',
    label: '!song — say what is playing',
  },
};

// Chat features (STREAM-48, STREAM-53), seeded by the same migration as their tables.
Object.assign(STARTER_COMMANDS, {
  highlight: {
    command: 'highlight',
    stepType: 'highlight.show',
    label: '!highlight — mod-only: reply to a message (Twitch) or name a viewer to show it large',
    minLevel: 'moderator',
  },
  ask: {
    command: 'ask',
    stepType: 'qna.ask',
    label: '!ask <question> — adds a question to the Q&A list (while Q&A is open)',
  },
  pixel: {
    command: 'pixel',
    stepType: 'pixel.paint',
    label: '!pixel <x> <y> <colour> — paint the shared canvas (mods: !pixel clear)',
  },
} satisfies typeof STARTER_COMMANDS);
