/**
 * One title for YouTube (STREAM-20): renames the live broadcasts, or the ones scheduled around the
 * wanted time, and creates a scheduled broadcast when there is none. The Data API has no field for
 * "vertical"/"Shorts": the vertical one is whichever broadcast is designated on the dashboard.
 */
import type { youtube_v3 } from '@googleapis/youtube';

export interface TitleOptions {
  title: string;
  createIfNone?: boolean;
  createVertical?: boolean;
  startAt?: string;
  privacy?: string;
  madeForKids?: boolean;
  /** Stream key (liveStream id) to attach to a new regular / vertical broadcast. */
  streamId?: string;
  verticalStreamId?: string;
  verticalBroadcastId?: string | null;
}

export interface BroadcastInfo {
  id: string;
  title: string;
  state: 'live' | 'scheduled';
  scheduledStartTime?: string;
  url: string;
  vertical: boolean;
  created: boolean;
}

export interface StreamKeyInfo {
  id: string;
  title: string;
  reusable: boolean;
}

export interface TitleReport {
  status: 'ok' | 'failed';
  detail?: string;
  data: { broadcasts: BroadcastInfo[]; streams: StreamKeyInfo[]; otherScheduled: number };
  /** Set when a vertical broadcast was created, to remember which one it is. */
  newVerticalBroadcastId?: string;
}

type Broadcast = youtube_v3.Schema$LiveBroadcast;

/** YouTube titles: at most 100 characters and no angle brackets. */
export function youtubeTitle(title: string): string {
  return [...title.replace(/[<>]/g, '').trim()].slice(0, 100).join('');
}

const HOUR = 60 * 60 * 1000;
/** A broadcast this close to "now" (or to the chosen time) is the one being prepared. */
const NOW_WINDOW = 24 * HOUR;
const CHOSEN_WINDOW = 12 * HOUR;

function isNear(b: Broadcast, target: number, window: number): boolean {
  const scheduled = Date.parse(b.snippet?.scheduledStartTime ?? '');
  return Number.isFinite(scheduled) && Math.abs(scheduled - target) <= window;
}

async function list(youtube: youtube_v3.Youtube, status: 'active' | 'upcoming') {
  const res = await youtube.liveBroadcasts.list({
    part: ['snippet', 'status'],
    broadcastStatus: status,
    broadcastType: 'all',
    maxResults: 50,
  });
  return res.data.items ?? [];
}

/** Stream key names and ids only: `cdn`, which holds the secret key itself, is never asked for. */
export async function listStreamKeys(youtube: youtube_v3.Youtube): Promise<StreamKeyInfo[]> {
  const res = await youtube.liveStreams.list({
    part: ['id', 'snippet', 'contentDetails'],
    mine: true,
    maxResults: 50,
  });
  return (res.data.items ?? []).map((s) => ({
    id: s.id ?? '',
    title: s.snippet?.title ?? 'stream key',
    reusable: s.contentDetails?.isReusable === true,
  }));
}

function info(
  b: Broadcast,
  state: 'live' | 'scheduled',
  opts: { verticalBroadcastId?: string | null },
  created = false,
): BroadcastInfo {
  return {
    id: b.id ?? '',
    title: b.snippet?.title ?? '',
    state,
    scheduledStartTime: b.snippet?.scheduledStartTime ?? undefined,
    url: `https://www.youtube.com/watch?v=${b.id}`,
    vertical: b.id === opts.verticalBroadcastId,
    created,
  };
}

/** The broadcasts as they stand, without changing anything. */
export async function listBroadcasts(
  youtube: youtube_v3.Youtube,
  verticalBroadcastId?: string | null,
): Promise<TitleReport> {
  const [active, upcoming, streams] = await Promise.all([
    list(youtube, 'active'),
    list(youtube, 'upcoming'),
    listStreamKeys(youtube),
  ]);
  const opts = { verticalBroadcastId };
  return {
    status: 'ok',
    data: {
      broadcasts: [
        ...active.map((b) => info(b, 'live', opts)),
        ...upcoming.map((b) => info(b, 'scheduled', opts)),
      ],
      streams,
      otherScheduled: 0,
    },
  };
}

async function create(
  youtube: youtube_v3.Youtube,
  opts: TitleOptions,
  title: string,
  streamId: string | undefined,
): Promise<{ broadcast: Broadcast; note?: string }> {
  // "Now" is a minute ahead: YouTube refuses a start time in the past.
  const start = opts.startAt ? new Date(opts.startAt) : new Date(Date.now() + 60_000);
  const res = await youtube.liveBroadcasts.insert({
    part: ['snippet', 'status', 'contentDetails'],
    requestBody: {
      snippet: { title, scheduledStartTime: start.toISOString() },
      status: {
        privacyStatus: opts.privacy ?? 'public',
        selfDeclaredMadeForKids: opts.madeForKids === true,
      },
      contentDetails: { enableAutoStart: true, enableAutoStop: true },
    },
  });
  const broadcast = res.data;
  if (!broadcast.id) throw new Error('YouTube returned no broadcast id');
  if (!streamId) {
    return { broadcast, note: 'No stream key is attached: pick one for it in YouTube Studio.' };
  }
  try {
    await youtube.liveBroadcasts.bind({ id: broadcast.id, streamId, part: ['id'] });
    return { broadcast };
  } catch (err) {
    return { broadcast, note: `Stream key not attached: ${(err as Error).message}` };
  }
}

export async function applyTitle(
  youtube: youtube_v3.Youtube,
  opts: TitleOptions,
): Promise<TitleReport> {
  const title = youtubeTitle(opts.title);
  const [active, upcoming] = await Promise.all([
    list(youtube, 'active'),
    list(youtube, 'upcoming'),
  ]);
  const live = active.length > 0;
  const target = opts.startAt ? Date.parse(opts.startAt) : Date.now();
  const current = live
    ? active
    : upcoming.filter((b) => isNear(b, target, opts.startAt ? CHOSEN_WINDOW : NOW_WINDOW));
  const state = live ? 'live' : 'scheduled';
  const isVertical = (b: Broadcast) => b.id === opts.verticalBroadcastId;
  const titleFor = (b: Broadcast) =>
    isVertical(b) && !title.endsWith(' [Shorts]')
      ? youtubeTitle(`${[...title].slice(0, 91).join('')} [Shorts]`)
      : title;

  const notes: string[] = [];
  const broadcasts: BroadcastInfo[] = [];
  let failed = false;

  for (const b of current) {
    const snippet = {
      ...b.snippet,
      title: titleFor(b),
      ...(!live && opts.startAt ? { scheduledStartTime: new Date(target).toISOString() } : {}),
    };
    try {
      await youtube.liveBroadcasts.update({
        part: ['snippet'],
        requestBody: { id: b.id, snippet },
      });
      broadcasts.push(info({ ...b, snippet }, state, opts));
    } catch (err) {
      failed = true;
      notes.push(`Could not rename "${b.snippet?.title}": ${(err as Error).message}`);
      broadcasts.push(info(b, state, opts));
    }
  }

  let streams: StreamKeyInfo[] = [];
  let newVerticalBroadcastId: string | undefined;
  try {
    streams = await listStreamKeys(youtube);
  } catch (err) {
    notes.push(`Could not list stream keys: ${(err as Error).message}`);
  }

  if (!live && opts.createIfNone) {
    const known = (id: string | undefined) => streams.find((s) => s.id === id)?.id;
    const wanted: { vertical: boolean; streamId: string | undefined }[] = [];
    if (!current.some((b) => !isVertical(b))) {
      wanted.push({
        vertical: false,
        streamId:
          known(opts.streamId) ??
          streams.find((s) => s.reusable && s.id !== opts.verticalStreamId)?.id,
      });
    }
    if (opts.createVertical && !current.some(isVertical)) {
      wanted.push({ vertical: true, streamId: known(opts.verticalStreamId) });
    }
    for (const { vertical, streamId } of wanted) {
      const name = vertical ? youtubeTitle(`${[...title].slice(0, 91).join('')} [Shorts]`) : title;
      try {
        const { broadcast, note } = await create(youtube, opts, name, streamId);
        if (note) notes.push(note);
        if (vertical) newVerticalBroadcastId = broadcast.id ?? undefined;
        broadcasts.push({ ...info(broadcast, 'scheduled', opts, true), vertical });
      } catch (err) {
        failed = true;
        notes.push(`Could not create the broadcast: ${(err as Error).message}`);
      }
    }
  }

  if (broadcasts.length === 0 && !failed) {
    failed = true;
    notes.push(
      'YouTube has no live or scheduled broadcast. Tick "create one" on the Stream page to make it.',
    );
  }

  return {
    status: failed ? 'failed' : 'ok',
    detail: notes.join(' ') || undefined,
    data: {
      broadcasts,
      streams,
      otherScheduled: live ? upcoming.length : upcoming.length - current.length,
    },
    newVerticalBroadcastId,
  };
}
