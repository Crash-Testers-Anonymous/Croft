/** Drop game steps: drop.parachute (!drop) and drop.plinko (!plinko). */
import { randomInt } from 'node:crypto';
import type { StreamEvent } from '@streamtool/shared';
import { parachute, plinko, proximityScore } from '../../games/drop-physics.js';
import {
  mayShow,
  pushOverlay,
  reply,
  safePictureUrl,
  screenName,
  viewerOf,
} from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest } from './shared.js';

const EMOTE_WORD = /^(?:[\p{L}\p{N}_:()-]|\p{Extended_Pictographic}|\u{200d}|\u{fe0f}){1,40}$/u;

/** The Twitch emote at `word`, from the positions Twitch sends with the message. */
function twitchEmoteUrl(event: StreamEvent, word: string): string | undefined {
  const data = event.data as { rawText?: unknown; emoteOffsets?: unknown };
  const text = String(data.rawText ?? '');
  for (const [id, ranges] of Object.entries((data.emoteOffsets ?? {}) as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(id) || !Array.isArray(ranges)) continue;
    const hit = ranges.some((range) => {
      const [from, to] = String(range).split('-').map(Number);
      return text.slice(from, to + 1) === word;
    });
    if (hit) return `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/3.0`;
  }
  return undefined;
}

/**
 * What rides the parachute: the emote typed after the command (a Twitch emote, or a word the
 * overlay looks up as an emote or draws as an emoji), else the viewer's picture. Twitch sends no
 * picture with chat, so the overlay asks the overlays service for it by id.
 */
function pictureOf(event: StreamEvent) {
  const word = commandArgs(event)[0];
  const emote = word && EMOTE_WORD.test(word) ? word : undefined;
  const emoteUrl = emote ? twitchEmoteUrl(event, emote) : undefined;
  const avatar =
    safePictureUrl(event.source.avatarUrl) ??
    (event.platform === 'twitch' && /^\d{1,20}$/.test(event.source.userId)
      ? `/overlays/avatar/twitch/${event.source.userId}`
      : undefined);
  return { url: emoteUrl ?? avatar, word: emoteUrl ? undefined : emote };
}

export function registerDropSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  function register(kind: repo.DropKind): void {
    registerActionStep(manifest(`drop.${kind}`), {
      type: `drop.${kind}`,
      schema: { type: 'object', properties: {} },
      async execute(context) {
        const event = context.event;
        const settings = await repo.getScreenSettings(db, 'drop');
        if (!settings.enabled || !settings[kind]) return { ok: true };
        if (!(await mayShow(db, event, commandArgs(event)[0] ?? ''))) return { ok: true };

        const seed = randomInt(0, 2 ** 31);
        const fall = parachute(seed);
        const board = plinko(seed, settings.multipliers.length - 1);
        const scoreFor = () =>
          kind === 'parachute'
            ? proximityScore(fall.landing, settings.target, settings.maxPoints)
            : Math.round(settings.plinkoPoints * settings.multipliers[board.slot]);
        const viewer = viewerOf(event);
        const result = await repo.playDrop(db, viewer, kind, settings, seed, scoreFor);
        const name = screenName(event);
        if (result.status !== 'ok') {
          // A cooldown stays quiet: answering every early retry would flood chat.
          if (result.status === 'poor') {
            const label = await repo.getCurrencyLabel(db);
            await reply(publisher, event, `${name}, a drop costs ${settings.entryCost} ${label}.`);
          }
          return { ok: true, output: { status: result.status } };
        }

        try {
          await pushOverlay(publisher, 'drop', 'drop.start', {
            kind,
            user: name,
            picture: pictureOf(event),
            seed,
            score: result.score,
            best: result.best,
            ...(kind === 'parachute'
              ? { ...fall, target: settings.target }
              : { ...board, multipliers: settings.multipliers }),
          });
        } catch (err) {
          await repo.voidDrop(db, viewer, result.id, settings.entryCost);
          return { ok: false, error: (err as Error).message };
        }
        return { ok: true, output: { score: result.score } };
      },
    });
  }

  register('parachute');
  register('plinko');
}
