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
  { command: string; stepType: string; label: string }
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
};
