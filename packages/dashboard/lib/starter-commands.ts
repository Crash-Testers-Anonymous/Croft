/**
 * Plain data, deliberately NOT in actions-core.ts — that file has 'use server' at the top, and
 * Next.js only allows a 'use server' file to export async functions, not a const object like
 * this one. createStarterCommand (actions-core.ts) and the Commands page both need this same
 * preset list, so it lives here instead.
 */
export const STARTER_COMMANDS: Record<string, { command: string; stepType: string; label: string }> = {
  commands: { command: 'commands', stepType: 'chat.help', label: '!commands — lists every enabled command' },
  quote: { command: 'quote', stepType: 'quote.command', label: '!quote — quote system' },
  '8ball': { command: '8ball', stepType: 'game.8ball', label: '!8ball — magic 8-ball' },
  balance: { command: 'balance', stepType: 'points.balance', label: '!balance — check your points' },
  give: { command: 'give', stepType: 'points.give', label: '!give — gift points to another viewer' },
  top: { command: 'top', stepType: 'points.leaderboard', label: '!top — points leaderboard' },
  roulette: { command: 'roulette', stepType: 'game.roulette', label: '!roulette — wager your points' },
  raid: { command: 'raid', stepType: 'game.raid', label: '!raid — hype-message-only, chat-initiated' },
};
