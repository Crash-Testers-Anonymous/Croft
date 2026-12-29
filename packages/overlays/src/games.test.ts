import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Database } from '@streamtool/db';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  getGameImage,
  getGameOverlayState,
  hasShape,
  pixelate,
  REVEAL_WIDTHS,
  revealStage,
  silhouette,
} from './games.js';

/** Answers the settings query, then the round query. */
function fakeDb(round: Record<string, unknown> | undefined): Database {
  const chain = (rows: unknown[]) => {
    const query: Record<string, unknown> = {
      // biome-ignore lint/suspicious/noThenProperty: stands in for a drizzle query
      then: (resolve: (v: unknown[]) => void) => resolve(rows),
    };
    for (const step of ['from', 'where', 'orderBy', 'limit']) query[step] = () => query;
    return query;
  };
  // Overlay settings first, then the round.
  const answers = [[], round ? [round] : []];
  return { select: () => chain(answers.shift() ?? []) } as unknown as Database;
}

const now = new Date('2026-05-01T12:00:00Z');
const round = {
  id: 4,
  game: 'trivia',
  status: 'open',
  state: { question: 'Q?', phase: 'playing' },
  secret: { answer: 'hidden-answer' },
  endsAt: new Date('2026-05-01T12:00:30Z'),
  endedAt: null,
};

describe('getGameOverlayState', () => {
  it('sends the public state and never the secret', async () => {
    const body = await getGameOverlayState(fakeDb(round), 'trivia', now);
    expect(body?.state).toMatchObject({ roundId: 4, question: 'Q?', status: 'open' });
    expect(JSON.stringify(body)).not.toContain('hidden-answer');
  });

  it('drops a finished round once it has been shown', async () => {
    const done = (ago: number) => ({
      ...round,
      status: 'done',
      endedAt: new Date(now.getTime() - ago * 1000),
    });
    expect((await getGameOverlayState(fakeDb(done(2)), 'trivia', now))?.state).not.toBeNull();
    expect((await getGameOverlayState(fakeDb(done(60)), 'trivia', now))?.state).toBeNull();
  });

  it('knows only the game overlays', async () => {
    expect(await getGameOverlayState(fakeDb(undefined), 'chat-box', now)).toBeNull();
  });
});

describe('pictures', () => {
  it('flattens a sprite to a shadow that keeps its outline', async () => {
    const pixels = Buffer.from([200, 100, 50, 255, 9, 9, 9, 0]);
    const source = await sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } })
      .png()
      .toBuffer();
    const out = await sharp(await silhouette(source))
      .raw()
      .toBuffer();
    expect([...out]).toEqual([15, 23, 42, 255, 15, 23, 42, 0]);
  });

  it('knows an emote with a shape from a full square', async () => {
    const square = (clear: number) =>
      sharp(
        Buffer.from(Array.from({ length: 100 }, (_, i) => [9, 9, 9, i < clear ? 0 : 255]).flat()),
        { raw: { width: 10, height: 10, channels: 4 } },
      )
        .png()
        .toBuffer();
    expect(await hasShape(await square(40))).toBe(true);
    expect(await hasShape(await square(0))).toBe(false);
  });

  it('brings an emote into focus only as time passes', () => {
    const endsAt = new Date(now.getTime() + 60_000);
    const at = (seconds: number) =>
      revealStage(endsAt, 60, new Date(now.getTime() + seconds * 1000));
    expect([at(0), at(11), at(12), at(30), at(59), at(90)]).toEqual([0, 0, 1, 2, 4, 4]);
  });

  it('throws the detail away before sending a picture', async () => {
    const stripes = Buffer.from(
      Array.from({ length: 100 * 100 }, (_, i) => (i % 2 ? [255, 255, 255] : [0, 0, 0])).flat(),
    );
    const source = await sharp(stripes, { raw: { width: 100, height: 100, channels: 3 } })
      .png()
      .toBuffer();
    const out = await sharp(await pixelate(source, REVEAL_WIDTHS[0]))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(out.info.width).toBe(300);
    const colours = new Set<string>();
    for (let x = 0; x < 300; x++) colours.add(String(out.data[x * out.info.channels]));
    expect(colours.size).toBeLessThanOrEqual(REVEAL_WIDTHS[0]);
    expect(colours.has('0') && colours.has('255')).toBe(false);
  });

  it('serves nothing for a cancelled round or a nonsense number', async () => {
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ ...round, status: 'cancelled' }] }) }),
    } as unknown as Database;
    expect(await getGameImage(db, 4)).toBeNull();
    expect(await getGameImage(db, 1e12)).toBeNull();
    expect(await getGameImage(db, Number.NaN)).toBeNull();
  });
});

describe('the picture of an emote', () => {
  it('is never fetched from a private address, whoever named it', async () => {
    const asked = vi.fn();
    const server = createServer((_req, res) => {
      asked();
      res.setHeader('content-type', 'image/png').end('x');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const imageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/4x.webp`;
    // `trusted` is what a round from before this check says about an address of 7TV's.
    const emote = { ...round, game: 'emote', secret: { answer: 'A', imageUrl, trusted: true } };
    const db = {
      select: () => ({ from: () => ({ where: async () => [emote] }) }),
    } as unknown as Database;
    await expect(getGameImage(db, 4)).rejects.toThrow();
    expect(asked).not.toHaveBeenCalled();
    server.close();
  });
});

describe('overlay pages', () => {
  // A page is served at /overlays/<name> with no trailing slash, so a relative "script.js"
  // would be asked for one level too high.
  const root = new URL('../public/overlays/', import.meta.url);
  const pages = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());

  it.each(pages.map((d) => d.name))('%s loads its files by absolute path', (overlay) => {
    const html = readFileSync(new URL(`${overlay}/index.html`, root), 'utf8');
    expect(html).not.toMatch(/<(script|link)[^>]+(src|href)="(?!\/|https?:)/);
  });
});
