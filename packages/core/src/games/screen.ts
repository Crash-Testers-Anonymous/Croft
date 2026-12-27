/**
 * What every screen game does with a chat event: decide whether the viewer may be shown, push to
 * an overlay, and answer in chat.
 */
import { actionSteps, type Database } from '@streamtool/db';
import type { ScreenGame, StreamEvent, UserLevel } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { findTrippedRule } from '../plugins/builtin/automod.js';
import { sendChatMessage } from '../plugins/builtin/shared.js';
import { publishCommand } from '../redis.js';
import * as repo from '../repo.js';

const NAME_MAX = 25;

/** Name as shown on screen: the display name, cut to a length that fits. */
export function screenName(event: Pick<StreamEvent, 'source'>): string {
  const name = event.source.displayName || event.source.username;
  return [...name].slice(0, NAME_MAX).join('');
}

export function viewerOf(event: StreamEvent): repo.Viewer {
  return {
    platform: event.platform,
    userId: event.source.userId,
    username: event.source.username,
    displayName: screenName(event),
  };
}

const GAME_STEPS: [string, ScreenGame][] = [
  ['catch.', 'catch'],
  ['drop.', 'drop'],
  ['avatar.', 'avatars'],
];

/** Actions that only do things for a game that is off, so !commands does not offer them. */
export async function actionsOfGamesThatAreOff(db: Database): Promise<Set<number>> {
  const settings = {
    catch: await repo.getScreenSettings(db, 'catch'),
    drop: await repo.getScreenSettings(db, 'drop'),
    avatars: await repo.getScreenSettings(db, 'avatars'),
  };
  const off = (stepType: string) => {
    const game = GAME_STEPS.find(([prefix]) => stepType.startsWith(prefix))?.[1];
    if (!game) return false;
    if (!settings[game].enabled) return true;
    if (stepType === 'drop.parachute') return !settings.drop.parachute;
    return stepType === 'drop.plinko' && !settings.drop.plinko;
  };
  const allOff = new Map<number, boolean>();
  for (const step of await db.select().from(actionSteps)) {
    allOff.set(step.actionId, (allOff.get(step.actionId) ?? true) && off(step.stepType));
  }
  return new Set([...allOff].filter(([, hidden]) => hidden).map(([id]) => id));
}

/**
 * False for a blocked viewer, for a name an automod word rule matches (spam heuristics would
 * misfire on names), and for `text` any enabled rule would act on. Nothing of theirs reaches the
 * screen then.
 */
export async function mayShow(db: Database, event: StreamEvent, text = ''): Promise<boolean> {
  if (await repo.isViewerBlocked(db, viewerOf(event))) return false;
  const rules = await repo.getEnabledAutomodRules(db);
  if (rules.length === 0) return true;
  const level = (event.data as { userLevel?: UserLevel } | undefined)?.userLevel ?? 'everyone';
  const words = rules.filter((r) => r.ruleType === 'word');
  const names = `${event.source.username} ${event.source.displayName}`;
  if (findTrippedRule(names, words, level)) return false;
  const emotes = (event.data as { emoteOffsets?: unknown } | undefined)?.emoteOffsets;
  return !text || !findTrippedRule(text, rules, level, emotes);
}

/** Only https pictures from a platform reach a browser source. */
export function safePictureUrl(url: unknown): string | undefined {
  return typeof url === 'string' && url.length <= 500 && url.startsWith('https://')
    ? url
    : undefined;
}

export async function pushOverlay(
  publisher: Redis,
  overlay: 'catch' | 'drop' | 'avatars',
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: { overlay, type, data },
  });
}

/** Answers where the viewer typed. TikTok has no way to send chat, so nothing arrives there. */
export async function reply(publisher: Redis, event: StreamEvent, message: string): Promise<void> {
  // Kick is not in CONNECTOR_BY_PLATFORM, so sendChatMessage would drop it.
  if (event.platform === 'kick') {
    await publishCommand(publisher, { target: 'kick', type: 'chat.send', payload: { message } });
    return;
  }
  await sendChatMessage(publisher, undefined, event, message);
}
