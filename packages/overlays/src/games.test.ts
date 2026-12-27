import { readFileSync } from 'node:fs';
import type { Database } from '@streamtool/db';
import { GAMES } from '@streamtool/shared';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { getGameImage, getGameOverlayState, silhouette } from './games.js';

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
  it('flattens a sprite to a shadow that keeps its outline', () => {
    const source = new PNG({ width: 2, height: 1 });
    source.data.set([200, 100, 50, 255, 9, 9, 9, 0]);
    const out = PNG.sync.read(silhouette(PNG.sync.write(source)));
    expect([...out.data]).toEqual([18, 8, 30, 255, 18, 8, 30, 0]);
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

describe('overlay pages', () => {
  // The page is served at /overlays/<name> with no trailing slash, so a relative "script.js"
  // would be asked for one level too high.
  it('loads its own files by absolute path', () => {
    for (const { overlay } of Object.values(GAMES)) {
      const html = readFileSync(
        new URL(`../public/overlays/${overlay}/index.html`, import.meta.url),
        'utf8',
      );
      expect(html).toContain(`src="/overlays/${overlay}/script.js"`);
      expect(html).not.toMatch(/(src|href)="(?!\/)/);
    }
  });
});
