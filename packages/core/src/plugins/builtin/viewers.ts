/**
 * Viewer features: checkin.claim, lurk.start, lurk.return, rank.show, walkon.play, departure.show
 * (!airport, for somebody announcing that they leave). Except for !airport, their seeded
 * actions start disabled (the dashboard's Viewers page turns them on).
 */
import {
  type Database,
  getBlockedWords,
  getViewerSettings,
  getViewerStanding,
  isHiddenViewer,
  parseMilestones,
  parseRanks,
  rankFor,
  viewerBotFilter,
} from '@streamtool/db';
import { formatDuration, type StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { checkIn } from '../../viewer/checkin.js';
import { endLurk, isLurking, listLurkers, startLurk } from '../../viewer/lurk.js';
import { claimWalkon, findWalkon, hasWalkon } from '../../viewer/walkon.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, chatMessageText, manifest, sendChatMessage } from './shared.js';

/** TikTok gives no way to send chat messages; Kick has no entry in CONNECTOR_BY_PLATFORM. */
async function reply(publisher: Redis, event: StreamEvent, message: string): Promise<void> {
  if (event.platform === 'kick') {
    await publishCommand(publisher, { target: 'kick', type: 'chat.send', payload: { message } });
    return;
  }
  await sendChatMessage(publisher, undefined, event, message);
}

async function show(
  publisher: Redis,
  overlay: string,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: { overlay, type, data },
  });
}

const nameOf = (event: StreamEvent) => event.source.displayName || event.source.username;

/** False for a hidden viewer, or when the name or their message trips an automod word rule. */
async function mayShow(db: Database, event: StreamEvent): Promise<boolean> {
  const [settings, words] = await Promise.all([getViewerSettings(db), getBlockedWords(db)]);
  return !isHiddenViewer(
    settings,
    words,
    event.source.username,
    event.source.displayName,
    chatMessageText(event) || String((event.data as { rawText?: unknown }).rawText ?? ''),
  );
}

/** Posts by the bot (or another of the streamer's accounts) are not a viewer coming back. */
async function isOwnPost(db: Database, event: StreamEvent): Promise<boolean> {
  if ((event.data as { fromSelf?: unknown }).fromSelf) return true;
  const isBot = await viewerBotFilter(db, event.platform);
  return isBot(event.source.userId, event.source.username);
}

export function registerViewerSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('checkin.claim'), {
    type: 'checkin.claim',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const { userId, username } = event.source;
      if (!userId) return { ok: true };
      const settings = await getViewerSettings(db);
      if (event.type === 'redeem') {
        const title = String((event.data as { rewardTitle?: unknown }).rewardTitle ?? '');
        const wanted = settings.rewardTitle.toLowerCase();
        if (!wanted || title.trim().toLowerCase() !== wanted) return { ok: true };
      }
      const result = await checkIn(
        db,
        event.platform,
        userId,
        username,
        parseMilestones(settings.milestones),
        undefined,
        nameOf(event),
      );
      const name = nameOf(event);
      if (result.status === 'offline') {
        await reply(publisher, event, `${name}, check-in opens when the stream is live.`);
      } else if (result.status === 'already') {
        await reply(
          publisher,
          event,
          `${name}, you are already checked in. Streak: ${result.streak}.`,
        );
      } else {
        const label = await repo.getCurrencyLabel(db);
        if (await mayShow(db, event)) {
          await show(publisher, 'stamp-card', 'checkin.stamp', {
            name,
            streak: result.streak,
            total: result.total,
            bonus: result.bonus,
            label,
          });
        }
        const bonus = result.bonus ? ` Milestone bonus: ${result.bonus} ${label}!` : '';
        await reply(
          publisher,
          event,
          `${name} checked in. Streak: ${result.streak} stream(s), ${result.total} in total.${bonus}`,
        );
      }
      return { ok: true, output: result };
    },
  });

  const pushLurkers = async (extra: Record<string, unknown> = {}) =>
    show(publisher, 'lurkers', 'lurkers.update', { entries: await listLurkers(db), ...extra });

  registerActionStep(manifest('lurk.start'), {
    type: 'lurk.start',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      if (!event.source.userId) return { ok: true };
      const onScreen = await mayShow(db, event);
      await startLurk(db, {
        platform: event.platform,
        userId: event.source.userId,
        username: nameOf(event),
        onScreen,
        at: new Date(event.timestamp),
      });
      await pushLurkers();
      await reply(publisher, event, `Thanks for lurking, ${nameOf(event)}!`);
      return { ok: true };
    },
  });

  registerActionStep(manifest('lurk.return'), {
    type: 'lurk.return',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const { userId } = event.source;
      if (!userId || !(await isLurking(db, event.platform, userId))) return { ok: true };
      if (await isOwnPost(db, event)) return { ok: true };
      // "!lurk" again is not coming back.
      const command = String((event.data as { command?: unknown }).command ?? '').toLowerCase();
      if (event.type === 'chat.command' && command === 'lurk') return { ok: true };
      const away = await endLurk(db, event.platform, userId, new Date(event.timestamp));
      if (away === null) return { ok: true };
      const awayText = formatDuration(away);
      const welcome = (await mayShow(db, event)) ? { name: nameOf(event), away: awayText } : null;
      await pushLurkers(welcome ? { welcome } : {});
      await reply(publisher, event, `Welcome back ${nameOf(event)}, you were away ${awayText}.`);
      return { ok: true, output: { awayMs: away } };
    },
  });

  registerActionStep(manifest('rank.show'), {
    type: 'rank.show',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      if (!event.source.userId) return { ok: true };
      const settings = await getViewerSettings(db);
      const ranks = parseRanks(settings.ranks);
      const name = nameOf(event);
      if (ranks.length === 0) {
        await reply(publisher, event, 'No ranks are set up yet.');
        return { ok: true };
      }
      const hours = settings.rankBasis === 'hours';
      const standing = await getViewerStanding(db, event.platform, event.source.userId);
      const value = hours ? Math.floor(standing.minutes / 60) : standing.points;
      const unit = hours ? 'hours watched' : await repo.getCurrencyLabel(db);
      const { rank, next } = rankFor(ranks, value);
      const have = rank ? `your rank is ${rank.name}` : 'no rank yet';
      const then = next ? ` Next: ${next.name} at ${next.at}.` : ' That is the top rank!';
      await reply(publisher, event, `${name}, ${have} (${value} ${unit}).${then}`);
      return { ok: true, output: { value, rank: rank?.name ?? null } };
    },
  });

  registerActionStep(manifest('departure.show'), {
    type: 'departure.show',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const { args } = context.event.data as { args?: unknown };
      const typed = Array.isArray(args) ? args.join(' ').trim().replace(/^@/, '') : '';
      if (typed.toLowerCase() === 'off') {
        await show(publisher, 'airport', 'departure.hide', {});
        return { ok: true };
      }
      const [settings, words] = await Promise.all([getViewerSettings(db), getBlockedWords(db)]);
      const hidden = isHiddenViewer(settings, words, typed, typed, '');
      const name = typed && !hidden ? typed.slice(0, 25) : 'Somebody';
      await show(publisher, 'airport', 'departure.show', { name });
      return { ok: true };
    },
  });

  registerActionStep(manifest('walkon.play'), {
    type: 'walkon.play',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const { userId } = event.source;
      if (!(await hasWalkon(db, event.platform, userId))) return { ok: true };
      const found = await findWalkon(db, event.platform, userId);
      if (!found || (await isOwnPost(db, event))) return { ok: true };
      // Checked before claiming, so a blocked message leaves the walk-on for the next one.
      if (!(await mayShow(db, event))) return { ok: true };
      const walkon = await claimWalkon(db, found.id);
      if (!walkon) return { ok: true };
      const url = (file: string) => (file ? `/overlays/assets/files/${file}` : '');
      await show(publisher, 'walk-on', 'walkon.show', {
        name: nameOf(event),
        greeting: walkon.greeting,
        soundUrl: url(walkon.soundFile),
        imageUrl: url(walkon.imageFile),
      });
      if (walkon.sayInChat && walkon.greeting) {
        await reply(publisher, event, `${walkon.greeting} ${nameOf(event)}`);
      }
      return { ok: true };
    },
  });
}
