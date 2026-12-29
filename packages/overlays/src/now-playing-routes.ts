/** HTTP side of now-playing: the overlay's reads, the POST endpoint and a ListenBrainz receiver. */
import type { Database } from '@streamtool/db';
import {
  asyncHandler,
  constantTimeEqual,
  parseListenBrainzSubmit,
  parsePostedTrack,
  trackTtlMs,
} from '@streamtool/shared';
import type { Express, Request } from 'express';
import { OVERLAYS_TOKEN } from './config.js';
import { type NowPlaying, nowPlayingSettings } from './now-playing.js';

/** A push without a track length stays this long. */
const PUSH_TTL_MS = 10 * 60_000;
/** The overlay relays Tuna every few seconds, so silence means OBS or Tuna has gone. */
const TUNA_TTL_MS = 30_000;

const tokenOf = (req: Request) =>
  String(req.get('authorization')?.replace(/^(Bearer|Token)\s+/i, '') ?? req.query.token ?? '');

export function registerNowPlayingRoutes(app: Express, db: Database, nowPlaying: NowPlaying): void {
  /** The token made for players on the Now Playing page. */
  async function isPlayer(req: Request): Promise<boolean> {
    const { apiToken } = await nowPlayingSettings(db);
    return Boolean(apiToken) && constantTimeEqual(tokenOf(req), apiToken);
  }

  // Behind the dashboard's address /now-playing is a page of the dashboard; /track is the same here.
  const TRACK = ['/now-playing/track', '/now-playing'];
  app.get(
    TRACK,
    asyncHandler(async (_req, res) => {
      res.json({ track: await nowPlaying.current() });
    }),
  );

  app.get(
    '/now-playing/cover',
    asyncHandler(async (req, res) => {
      const cover = await nowPlaying.cover(String(req.query.id ?? ''));
      if (!cover) {
        res.sendStatus(404);
        return;
      }
      res.type(cover.headers.get('content-type') as string);
      res.send(Buffer.from(await cover.arrayBuffer()));
    }),
  );

  app.post(
    TRACK,
    asyncHandler(async (req, res) => {
      // OVERLAYS_TOKEN is what the overlay page itself has, for relaying Tuna.
      const overlay = Boolean(OVERLAYS_TOKEN) && constantTimeEqual(tokenOf(req), OVERLAYS_TOKEN!);
      if (!overlay && !(await isPlayer(req))) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      const track = parsePostedTrack(req.body);
      if (track === undefined) {
        res.status(400).json({ error: 'send {"title": "...", "artist": "..."}' });
        return;
      }
      const source = track?.source ?? (req.body?.data !== undefined ? 'tuna' : 'api');
      const ttl = source === 'tuna' ? TUNA_TTL_MS : PUSH_TTL_MS;
      await nowPlaying.report(
        source,
        track,
        track && source !== 'tuna' ? trackTtlMs(track, ttl) : ttl,
      );
      res.json({ ok: true });
    }),
  );

  app.get(
    '/now-playing/listenbrainz/1/validate-token',
    asyncHandler(async (req, res) => {
      const valid = await isPlayer(req);
      res.json({
        code: 200,
        valid,
        message: valid ? 'Token valid.' : 'Token invalid.',
        ...(valid ? { user_name: 'croft' } : {}),
      });
    }),
  );

  app.post(
    '/now-playing/listenbrainz/1/submit-listens',
    asyncHandler(async (req, res) => {
      if (!(await isPlayer(req))) {
        res.status(401).json({ code: 401, error: 'Invalid authorization token.' });
        return;
      }
      const track = parseListenBrainzSubmit(req.body);
      if (track !== undefined) {
        await nowPlaying.report(
          'listenbrainz',
          track,
          track ? trackTtlMs(track, PUSH_TTL_MS) : PUSH_TTL_MS,
        );
      }
      res.json({ status: 'ok' });
    }),
  );
}
