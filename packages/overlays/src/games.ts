/**
 * The points games' overlays: the state a browser source loads (and re-reads) and the picture for
 * the guessing games. core runs the games; this only reads. A round's `secret` column is never sent
 * out — it is read here just to build the picture, reduced to its shadow until the round is over.
 */
import { type Database, gameRounds } from '@streamtool/db';
import { asyncHandler, GAME_IDS, GAMES, guardedFetch, publicRound } from '@streamtool/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Express } from 'express';
import sharp from 'sharp';
import { getSprite } from './pokeball.js';
import { getSettings } from './settings.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export async function getGameOverlayState(db: Database, overlay: string, now = new Date()) {
  const game = GAME_IDS.find((id) => GAMES[id].overlay === overlay);
  if (!game) return null;
  const { showSeconds } = await getSettings(db, overlay);
  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.game, game), inArray(gameRounds.status, ['open', 'done'])))
    // An open round first ("open" sorts after "done"), then the newest.
    .orderBy(desc(gameRounds.status), desc(gameRounds.id))
    .limit(1);
  const fresh =
    round?.status === 'open' ||
    (round?.endedAt && now.getTime() - round.endedAt.getTime() < Number(showSeconds) * 1000);
  return {
    state: round && fresh ? publicRound(round) : null,
    serverTime: now.toISOString(),
  };
}

/** The same shape, flattened to one dark colour, as in "Who's that Pokemon?". */
export async function silhouette(png: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 15;
    data[i + 1] = 23;
    data[i + 2] = 42;
  }
  return sharp(data, { raw: info }).png().toBuffer();
}

/** Whether it has a shape at all: a picture without see-through parts would be a dark square. */
export async function hasShape(image: Buffer): Promise<boolean> {
  const { data } = await sharp(image)
    .ensureAlpha()
    .extractChannel('alpha')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const clear = data.reduce((n, alpha) => n + (alpha < 128 ? 1 : 0), 0);
  return clear / data.length > 0.05;
}

/** How many pixels across the emote is at each stage of coming into focus. */
export const REVEAL_WIDTHS = [5, 7, 10, 14, 20];

/** The stage an open round has reached, from how much of its time is gone. */
export function revealStage(endsAt: Date, roundSeconds: number, now: Date): number {
  // Multiplied before dividing, so that a stage starts exactly on its second.
  const total = roundSeconds * 1000;
  const gone = total - (endsAt.getTime() - now.getTime());
  const stage = Math.floor((gone * REVEAL_WIDTHS.length) / total);
  return Math.max(0, Math.min(REVEAL_WIDTHS.length - 1, stage));
}

/** A blocky copy: the detail is thrown away here, so it never reaches the browser. */
export async function pixelate(image: Buffer, width: number): Promise<Buffer> {
  const small = await sharp(image).resize(width, width, { fit: 'inside' }).png().toBuffer();
  return sharp(small).resize(300, 300, { fit: 'inside', kernel: 'nearest' }).png().toBuffer();
}

async function fetchImage(url: string) {
  // Typed by the streamer, or named by 7TV or BTTV: no private hosts, no redirects into them.
  const res = await guardedFetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !/^image\/(png|gif|webp|jpeg|avif)/.test(type)) return null;
  if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) return null;
  const body = Buffer.from(await res.arrayBuffer());
  return body.length > MAX_IMAGE_BYTES ? null : { type, body };
}

/** The emote of the last round asked for, so that each stage does not download it again. */
let held: { key: string; image: { type: string; body: Buffer } } | null = null;

export async function getGameImage(db: Database, roundId: number, now = new Date()) {
  if (!Number.isInteger(roundId) || roundId <= 0 || roundId > 2_147_483_647) return null;
  const [round] = await db.select().from(gameRounds).where(eq(gameRounds.id, roundId));
  if (!round || (round.status !== 'open' && round.status !== 'done')) return null;
  const secret = round.secret as {
    speciesId?: number;
    imageUrl?: string;
    roundSeconds?: number;
  };
  if (round.game === 'pokemon' && secret.speciesId) {
    const sprite = await getSprite(secret.speciesId);
    if (!sprite) return null;
    return { type: 'image/png', body: round.status === 'open' ? await silhouette(sprite) : sprite };
  }
  if (round.game === 'emote' && secret.imageUrl) {
    const key = `${round.id} ${secret.imageUrl}`;
    const image = held?.key === key ? held.image : await fetchImage(secret.imageUrl);
    if (!image) return null;
    held = { key, image };
    if (round.status !== 'open' || !round.endsAt) return image;
    if (await hasShape(image.body)) {
      return { type: 'image/png', body: await silhouette(image.body) };
    }
    const stage = revealStage(round.endsAt, secret.roundSeconds ?? 60, now);
    return { type: 'image/png', body: await pixelate(image.body, REVEAL_WIDTHS[stage]) };
  }
  return null;
}

export function registerGameOverlayRoutes(app: Express, db: Database): void {
  app.get(
    '/overlays/games/:overlay/state',
    asyncHandler(async (req, res) => {
      const state = await getGameOverlayState(db, String(req.params.overlay));
      if (!state) return res.status(404).json({ error: 'not found' });
      res.set('cache-control', 'no-store').json(state);
    }),
  );

  // For the dashboard's test button, which has no round to draw from.
  app.get(
    '/overlays/games/image/test',
    asyncHandler(async (req, res) => {
      const sprite = await getSprite(25).catch(() => null);
      if (!sprite) return res.status(404).json({ error: 'not found' });
      const open = req.query.phase === 'playing';
      res.type('image/png').send(open ? await silhouette(sprite) : sprite);
    }),
  );

  app.get(
    '/overlays/games/image/:roundId',
    asyncHandler(async (req, res) => {
      const image = await getGameImage(db, Number(req.params.roundId)).catch(() => null);
      if (!image) return res.status(404).json({ error: 'not found' });
      res
        .set({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        .type(image.type)
        .send(image.body);
    }),
  );
}
