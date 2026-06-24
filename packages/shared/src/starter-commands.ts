/**
 * The built-in chat commands core ships an action step for (quote system, points
 * balance/give/leaderboard, chat games, !uptime, !commands). Single source of truth for two
 * consumers that must never drift apart:
 *   - packages/core/src/seed.ts seeds these automatically on a fresh install's first boot (no
 *     actions exist yet), so a brand-new instance — a new streamer's setup, or this repo's own
 *     `docker compose up` on an empty volume — gets them working out of the box instead of
 *     requiring someone to click through the Dashboard once per install.
 *   - packages/dashboard's Commands page "Starter commands" section still offers the same list
 *     as one-click adds for anyone who deleted one, or whose instance predates a given entry
 *     being added here.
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
};
