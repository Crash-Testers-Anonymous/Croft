/**
 * Fun chat-game builtin action steps: 8ball, roulette, raid, duel, votekick, bingo. Split out of
 * what used to be one 1,200+-line builtin.ts — see this directory's own index.ts for the split
 * rationale.
 */
import type { Platform } from '@streamtool/shared';
import {
  clearVotekick,
  createDuelChallenge,
  DUEL_TIMEOUT_SECONDS,
  recordVotekickVote,
  takeDuelChallenge,
} from '../../game-state.js';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { moderationConnector } from '../platform-targets.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const EIGHT_BALL_RESPONSES = [
  'It is certain.',
  'Without a doubt.',
  'Yes, definitely.',
  'You may rely on it.',
  'As I see it, yes.',
  'Most likely.',
  'Outlook good.',
  'Signs point to yes.',
  'Reply hazy, try again.',
  'Ask again later.',
  'Better not tell you now.',
  'Cannot predict now.',
  'Concentrate and ask again.',
  "Don't count on it.",
  'My reply is no.',
  'My sources say no.',
  'Outlook not so good.',
  'Very doubtful.',
];

export function registerGameSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('game.8ball'), {
    type: 'game.8ball',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const response =
        EIGHT_BALL_RESPONSES[Math.floor(Math.random() * EIGHT_BALL_RESPONSES.length)];
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        `🎱 ${response}`,
      );
      return { ok: true, output: { response } };
    },
  });

  // 50/50 double-or-nothing — no house edge by design, this is a fun/self-contained MVP, not a
  // gambling-economy feature (no configurable odds/limits — that'd need product input on what
  // "fair" means here, so it's left at the simplest defensible default).
  registerActionStep(manifest('game.roulette'), {
    type: 'game.roulette',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const amount = Number(args[0]);
      if (!Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !roulette <amount>');
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      if (balance < amount) {
        await reply(`You only have ${balance} ${label}.`);
        return { ok: true };
      }
      const won = Math.random() < 0.5;
      const newBalance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        won ? amount : -amount,
        'roulette',
      );
      await reply(
        won
          ? `🎰 ${context.event.source.username} won ${amount} ${label}! Balance: ${newBalance}.`
          : `🎰 ${context.event.source.username} lost ${amount} ${label}. Balance: ${newBalance}.`,
      );
      return { ok: true, output: { won, balance: newBalance } };
    },
  });

  // Chat-initiated hype message — deliberately distinct from the platform's real raid event
  // (see @streamtool/shared's EventType 'raid', already handled by alert-box etc.); this is a
  // "!raid <channel>" fun/community command with no platform API call behind it.
  registerActionStep(manifest('game.raid'), {
    type: 'game.raid',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const target = (args[0] ?? '').replace(/^@/, '');
      const message = target
        ? `🚨 ${context.event.source.username} is leading a raid on ${target}! Let's go! 🚨`
        : `🚨 ${context.event.source.username} is starting a raid! 🚨`;
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        message,
      );
      return { ok: true };
    },
  });

  // --- Duel (#31): !duel <user> <amount> issues a challenge; the target has
  // DUEL_TIMEOUT_SECONDS to !accept or !decline. 50/50 coin flip on acceptance, winner takes both
  // stakes — same no-house-edge fairness model as game.roulette. Pending state lives in Redis
  // (game-state.ts), not Postgres — a duel challenge is inherently short-lived and doesn't need
  // to survive a restart, same reasoning as first-time-chatters.ts.
  registerActionStep(manifest('game.duel'), {
    type: 'game.duel',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const args = commandArgs(context.event);
      const targetUsername = (args[0] ?? '').replace(/^@/, '');
      const amount = Number(args[1]);
      if (!targetUsername || !Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !duel <user> <amount>');
        return { ok: true };
      }
      if (targetUsername.toLowerCase() === context.event.source.username.toLowerCase()) {
        await reply("You can't duel yourself.");
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      if (balance < amount) {
        await reply(`You only have ${balance} ${label}.`);
        return { ok: true };
      }
      const target = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!target) {
        await reply(`${targetUsername} hasn't chatted yet — can't duel them.`);
        return { ok: true };
      }
      const created = await createDuelChallenge(publisher, context.event.platform, target.userId, {
        challengerId: context.event.source.userId,
        challengerUsername: context.event.source.username,
        amount,
      });
      if (!created) {
        await reply(`${target.username} already has a pending duel — try again in a bit.`);
        return { ok: true };
      }
      await reply(
        `⚔️ ${context.event.source.username} challenges ${target.username} to a duel for ${amount} ${label}! ${target.username}, type !accept or !decline within ${DUEL_TIMEOUT_SECONDS}s.`,
      );
      return { ok: true };
    },
  });

  async function resolveDuel(
    context: Parameters<Parameters<typeof registerActionStep>[1]['execute']>[0],
    params: Record<string, unknown>,
    accept: boolean,
  ) {
    const reply = (message: string) =>
      sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        message,
      );
    const challenge = await takeDuelChallenge(
      publisher,
      context.event.platform,
      context.event.source.userId,
    );
    if (!challenge) {
      await reply("You don't have a pending duel challenge.");
      return { ok: true };
    }
    if (!accept) {
      await reply(`${context.event.source.username} declined the duel.`);
      return { ok: true };
    }

    const label = await repo.getCurrencyLabel(db);
    const challengerBalance = await repo.getLoyaltyBalance(
      db,
      context.event.platform,
      challenge.challengerId,
    );
    const targetBalance = await repo.getLoyaltyBalance(
      db,
      context.event.platform,
      context.event.source.userId,
    );
    if (challengerBalance < challenge.amount || targetBalance < challenge.amount) {
      await reply(
        `Duel cancelled — one of you no longer has ${challenge.amount} ${label} available.`,
      );
      return { ok: true };
    }

    const challengerWon = Math.random() < 0.5;
    const winner = challengerWon
      ? { userId: challenge.challengerId, username: challenge.challengerUsername }
      : { userId: context.event.source.userId, username: context.event.source.username };
    const loser = challengerWon
      ? { userId: context.event.source.userId, username: context.event.source.username }
      : { userId: challenge.challengerId, username: challenge.challengerUsername };

    const result = await repo.transferLoyaltyPoints(
      db,
      context.event.platform,
      loser,
      winner,
      challenge.amount,
    );
    if (!result) {
      await reply(`Duel cancelled — ${loser.username} no longer has enough ${label}.`);
      return { ok: true };
    }
    await reply(
      `⚔️ ${winner.username} wins the duel and takes ${challenge.amount} ${label} from ${loser.username}!`,
    );
    return { ok: true, output: { winner: winner.userId, amount: challenge.amount } };
  }

  registerActionStep(manifest('game.duel_accept'), {
    type: 'game.duel_accept',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      return resolveDuel(context, params, true);
    },
  });

  registerActionStep(manifest('game.duel_decline'), {
    type: 'game.duel_decline',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      return resolveDuel(context, params, false);
    },
  });

  // --- Votekick (#31): !votekick <user> — anyone can start/vote, no permission gate (the vote
  // count itself is the check). Passing dispatches a REAL mod.timeout, same dynamic-target
  // resolution chat.link_guard uses. Threshold/window/timeout duration are dashboard-configurable
  // (repo.getVotekickSettings), not hardcoded. Can't be used against the connected streamer
  // account — there's no persisted per-viewer moderator list in this schema to check "is the
  // TARGET a mod" against (userLevel is only known live, on that user's own chat event), so this
  // is the one DB-backed protection actually available: platform_accounts (role='streamer').
  registerActionStep(manifest('game.votekick'), {
    type: 'game.votekick',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const args = commandArgs(context.event);
      const targetUsername = (args[0] ?? '').replace(/^@/, '');
      if (!targetUsername) {
        await reply('Usage: !votekick <user>');
        return { ok: true };
      }
      if (targetUsername.toLowerCase() === context.event.source.username.toLowerCase()) {
        await reply("You can't votekick yourself.");
        return { ok: true };
      }

      const streamerUsername = await repo.getStreamerUsername(db, context.event.platform);
      if (streamerUsername?.toLowerCase() === targetUsername.toLowerCase()) {
        await reply("Can't votekick the streamer.");
        return { ok: true };
      }

      const target = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!target) {
        await reply(`${targetUsername} hasn't chatted yet — can't votekick them.`);
        return { ok: true };
      }

      const settings = await repo.getVotekickSettings(db);
      const votes = await recordVotekickVote(
        publisher,
        context.event.platform,
        target.userId,
        context.event.source.userId,
        settings.windowSeconds,
      );
      if (votes < settings.threshold) {
        await reply(`Votekick against ${target.username}: ${votes}/${settings.threshold} votes.`);
        return { ok: true, output: { votes, passed: false } };
      }

      await clearVotekick(publisher, context.event.platform, target.userId);
      const connectorTarget = moderationConnector(context.event.platform);
      if (connectorTarget) {
        await publishCommand(publisher, {
          target: connectorTarget,
          type: 'mod.timeout',
          payload: {
            userId: target.userId,
            durationSeconds: settings.timeoutSeconds,
            reason: 'votekick',
          },
        });
      }
      await reply(
        connectorTarget
          ? `🗳️ Votekick against ${target.username} passed! Timed out.`
          : `🗳️ Votekick against ${target.username} passed, but I can't time anyone out here.`,
      );
      return { ok: true, output: { votes, passed: true } };
    },
  });

  // --- Bingo (#31): a single shared 5x5 board per install (bingoBoard is a singleton row), a
  // free center square, phrases drawn from the streamer-authored bingoPhrases pool. Marking is a
  // mod/broadcaster action (!bingo <n>), not automatic chat-phrase detection — see #31's
  // design doc for why. Win = any completed row/column/diagonal.
  const BOARD_SIZE = 5;
  const CENTER_INDEX = 12;

  function hasBingo(squares: Array<{ text: string; marked: boolean } | null>): boolean {
    const hit = (i: number) => squares[i] === null || squares[i]?.marked === true;
    for (let row = 0; row < BOARD_SIZE; row++) {
      if ([0, 1, 2, 3, 4].every((col) => hit(row * BOARD_SIZE + col))) return true;
    }
    for (let col = 0; col < BOARD_SIZE; col++) {
      if ([0, 1, 2, 3, 4].every((row) => hit(row * BOARD_SIZE + col))) return true;
    }
    if ([0, 1, 2, 3, 4].every((i) => hit(i * BOARD_SIZE + i))) return true;
    if ([0, 1, 2, 3, 4].every((i) => hit(i * BOARD_SIZE + (BOARD_SIZE - 1 - i)))) return true;
    return false;
  }

  registerActionStep(manifest('game.bingo_new'), {
    type: 'game.bingo_new',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const level = (context.event.data as { userLevel?: string } | undefined)?.userLevel;
      if (level !== 'moderator' && level !== 'broadcaster') {
        await reply('Only mods can start a new bingo board.');
        return { ok: true };
      }
      const board = await repo.drawBingoBoard(db);
      if (!board) {
        await reply('Not enough bingo phrases configured — add some on the dashboard first.');
        return { ok: true };
      }
      await publishCommand(publisher, {
        target: 'overlays',
        type: 'overlay.trigger',
        payload: { overlay: 'bingo', type: 'bingo.new', data: { squares: board } },
      });
      await reply('🎉 New bingo board! Use !bingo <n> to mark a square.');
      return { ok: true, output: { squares: board } };
    },
  });

  registerActionStep(manifest('game.bingo_mark'), {
    type: 'game.bingo_mark',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const level = (context.event.data as { userLevel?: string } | undefined)?.userLevel;
      if (level !== 'moderator' && level !== 'broadcaster') {
        await reply('Only mods can mark the bingo board.');
        return { ok: true };
      }
      const args = commandArgs(context.event);
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1 || n > BOARD_SIZE * BOARD_SIZE) {
        await reply(`Usage: !bingo <1-${BOARD_SIZE * BOARD_SIZE}>`);
        return { ok: true };
      }
      const index = n - 1;
      if (index === CENTER_INDEX) {
        await reply('That square is already free.');
        return { ok: true };
      }
      const squares = await repo.markBingoSquare(db, index);
      if (!squares) {
        await reply('No active bingo board — start one with !bingonew.');
        return { ok: true };
      }
      if (hasBingo(squares)) {
        await reply('🎉 BINGO! We have a winner!');
        await publishCommand(publisher, {
          target: 'overlays',
          type: 'overlay.trigger',
          payload: { overlay: 'bingo', type: 'bingo.win', data: { squares } },
        });
        return { ok: true, output: { squares, bingo: true } };
      }
      await publishCommand(publisher, {
        target: 'overlays',
        type: 'overlay.trigger',
        payload: { overlay: 'bingo', type: 'bingo.mark', data: { squares } },
      });
      await reply(`Marked square ${n}.`);
      return { ok: true, output: { squares, bingo: false } };
    },
  });
}
