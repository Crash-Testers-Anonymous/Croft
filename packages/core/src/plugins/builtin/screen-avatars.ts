/**
 * Stream avatar steps: avatar.seen (every chat message), avatar.jump / dance / hug, avatar.hugs
 * (opt out) and avatar.outfit.
 */
import { type AvatarSettings, createLogger, OUTFITS, type StreamEvent } from '@streamtool/shared';
import { Batcher } from '../../batcher.js';
import {
  mayShow,
  passesAutomod,
  pushOverlay,
  reply,
  screenName,
  viewerOf,
} from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, chatMessageText, commandArgs, manifest } from './shared.js';

const log = createLogger('core').child({ module: 'avatars' });

/** Per statement: Postgres takes a limited number of values. */
const MAX_ARRIVALS = 1000;

let arriving: Promise<unknown> = Promise.resolve();
/** Resolves when everybody who chatted so far has walked in. */
export const avatarsArrived = (): Promise<unknown> => arriving;

/** What was said, for automod: a command's event has its text in rawText. */
function saidIn(event: StreamEvent): string {
  const raw = (event.data as { rawText?: unknown }).rawText;
  return typeof raw === 'string' ? raw : chatMessageText(event);
}

const character = (p: repo.AvatarProfile) => ({
  id: `${p.platform}:${p.userId}`,
  name: [...p.displayName].slice(0, 25).join(''),
  outfit: p.outfit,
});

interface Present {
  event: StreamEvent;
  settings: AvatarSettings;
  me: repo.AvatarProfile;
}

export function registerAvatarSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  /** Runs `act` for a viewer who may be shown, after noting that they are here. */
  function register(type: string, act: (ctx: Present) => Promise<void>): void {
    registerActionStep(manifest(type), {
      type,
      schema: { type: 'object', properties: {} },
      async execute(context) {
        const event = context.event;
        const settings = await repo.getScreenSettings(db, 'avatars');
        if (!settings.enabled) return { ok: true };
        if (!(await mayShow(db, event, saidIn(event)))) return { ok: true };
        const me = await repo.seeAvatar(db, viewerOf(event), screenName(event));
        await act({ event, settings, me });
        return { ok: true };
      },
    });
  }

  const show = (type: string, data: Record<string, unknown>) =>
    pushOverlay(publisher, 'avatars', type, data);

  // Runs on every chat line, so nothing here waits for the database: who was not seen a moment ago
  // is looked up next to it, together with everybody else who came in meanwhile.
  const arrivals = new Batcher<repo.Viewer & { displayName: string }>(
    async (batch) => {
      const viewers = [...batch.values()];
      for (let i = 0; i < viewers.length; i += MAX_ARRIVALS) {
        const some = viewers.slice(i, i + MAX_ARRIVALS);
        const profiles = await repo.rememberAvatars(async () =>
          repo.seeAvatars(db, await repo.withoutBlocked(db, some)),
        );
        await Promise.all(profiles.map((p) => show('avatar.seen', character(p))));
      }
    },
    (_old, added) => added,
  );

  registerActionStep(manifest('avatar.seen'), {
    type: 'avatar.seen',
    schema: { type: 'object', properties: {} },
    async execute({ event }) {
      if (!(await repo.avatarSettings(db)).enabled) return { ok: true };
      if (!(await passesAutomod(db, event, saidIn(event)))) return { ok: true };
      const viewer = { ...viewerOf(event), displayName: screenName(event) };
      const known = repo.recentAvatar(viewer, viewer.displayName);
      if (known) {
        await show('avatar.seen', character(known));
        return { ok: true };
      }
      const { first, done } = arrivals.add(`${viewer.platform}:${viewer.userId}`, viewer);
      if (first) {
        arriving = done.catch((error) => log.error('avatars could not walk in', { error }));
      }
      return { ok: true };
    },
  });

  for (const action of ['jump', 'dance'] as const) {
    register(`avatar.${action}`, async ({ me }) =>
      show('avatar.action', { ...character(me), action }),
    );
  }

  register('avatar.hug', async ({ event, settings, me }) => {
    if (!settings.hugs) return;
    const words = commandArgs(event).filter(Boolean);
    const name = words.join(' ').replace(/^@/, '');
    if (!name) return reply(publisher, event, `${screenName(event)}, try !hug <name>`);
    const find = (who: string) =>
      repo.findPresentAvatar(db, event.platform, who, settings.idleMinutes);
    // Display names may have spaces; failing that, the first word is the name.
    const target = (await find(name)) ?? (words.length > 1 ? await find(words[0]) : null);
    // The same answer for "not here" and "opted out": nobody's choice is announced in chat.
    if (!target || target.userId === me.userId || target.hugsOptOut) {
      return reply(publisher, event, `${screenName(event)}, there's no one to hug by that name.`);
    }
    await show('avatar.action', {
      ...character(me),
      action: 'hug',
      targetId: `${target.platform}:${target.userId}`,
      target: character(target),
    });
  });

  register('avatar.hugs', async ({ event }) => {
    const choice = (commandArgs(event)[0] ?? '').toLowerCase();
    if (choice !== 'on' && choice !== 'off') {
      return reply(publisher, event, 'Use !hugs off to opt out of hugs, !hugs on to allow them.');
    }
    await repo.setHugsOptOut(db, viewerOf(event), choice === 'off');
    await reply(publisher, event, `${screenName(event)}, hugs are ${choice} for you.`);
  });

  register('avatar.outfit', async ({ event, settings, me }) => {
    const wanted = (commandArgs(event)[0] ?? '').toLowerCase();
    const outfit = OUTFITS.find((o) => o.id === wanted);
    const label = await repo.getCurrencyLabel(db);
    if (!outfit) {
      const list = OUTFITS.map((o) =>
        me.ownedOutfits.includes(o.id) || o.id === 'default'
          ? `${o.id} (yours)`
          : `${o.id} (${settings.outfitPrices[o.id]} ${label})`,
      ).join(', ');
      return reply(publisher, event, `Outfits: ${list}. !outfit <name>`);
    }
    const price = settings.outfitPrices[outfit.id];
    const result = await repo.wearOutfit(db, viewerOf(event), outfit.id, price);
    if (result === 'poor') {
      return reply(publisher, event, `${screenName(event)}, ${outfit.id} costs ${price} ${label}.`);
    }
    await show('avatar.seen', { ...character(me), outfit: outfit.id });
    if (result === 'bought') {
      await reply(publisher, event, `${screenName(event)} bought the ${outfit.name}!`);
    }
  });
}
