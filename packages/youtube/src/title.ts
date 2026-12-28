/**
 * One title for YouTube (STREAM-20): renames the live broadcasts, or the ones scheduled around the
 * wanted time, and creates a scheduled broadcast when there is none. The Data API has no field for
 * "vertical"/"Shorts": the vertical one is the broadcast picked on the dashboard, one Croft made
 * as vertical, or one bound to the vertical stream key (STREAM-70).
 */
import type { youtube_v3 } from '@googleapis/youtube';
import { verticalYoutubeTitle, youtubeTitle } from '@streamtool/shared/youtube-title';

/** What tells the vertical broadcast apart. */
export interface VerticalHints {
  /** Picked on the dashboard. */
  verticalBroadcastId?: string | null;
  /** The vertical stream key: a broadcast bound to it is the vertical one. */
  verticalStreamId?: string;
  /** Broadcasts Croft made earlier. */
  croft?: CroftBroadcast[];
}

export interface VerticalTitles {
  /** A title of its own for the vertical broadcast, for this push only. */
  verticalTitle?: string;
  verticalPrefix?: string;
  verticalSuffix?: string;
}

export interface TitleOptions extends VerticalHints, VerticalTitles {
  title: string;
  createIfNone?: boolean;
  createVertical?: boolean;
  startAt?: string;
  privacy?: string;
  madeForKids?: boolean;
  /** Stream key (liveStream id) to attach to a new regular broadcast. */
  streamId?: string;
  /** The broadcast picked in the form. */
  broadcastId?: string;
}

export interface CroftBroadcast {
  id: string;
  vertical: boolean;
}

export interface BroadcastInfo {
  id: string;
  title: string;
  state: 'live' | 'scheduled';
  scheduledStartTime?: string;
  url: string;
  vertical: boolean;
  created: boolean;
  /** The new title was refused: `title` is still the old one. */
  failed?: boolean;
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
  created?: CroftBroadcast[];
}

type Broadcast = youtube_v3.Schema$LiveBroadcast;

const HOUR = 60 * 60 * 1000;
/** A scheduled broadcast this long past its time was never started and is not "the next one". */
const OVERDUE = 12 * HOUR;
/** A regular and a vertical broadcast starting this close together are one stream. */
const SAME_STREAM = HOUR;

const startOf = (b: Broadcast) =>
  Date.parse(b.snippet?.actualStartTime ?? b.snippet?.scheduledStartTime ?? '');

function nearest(list: Broadcast[], target: number): Broadcast | undefined {
  return [...list].sort((a, b) => Math.abs(startOf(a) - target) - Math.abs(startOf(b) - target))[0];
}

async function list(youtube: youtube_v3.Youtube, status: 'active' | 'upcoming') {
  const res = await youtube.liveBroadcasts.list({
    part: ['snippet', 'status', 'contentDetails'],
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

/**
 * Which broadcasts are vertical. Picked by hand beats made by Croft, which beats the stream key;
 * that order only matters between broadcasts of one stream. A picked broadcast that is gone
 * matches nothing.
 */
function findVertical(
  active: Broadcast[],
  upcoming: Broadcast[],
  hints: VerticalHints,
): (b: Broadcast) => boolean {
  const all = [...active, ...upcoming];
  const rank = (b: Broadcast) => {
    if (b.id === hints.verticalBroadcastId) return 3;
    if (hints.croft?.some((c) => c.id === b.id && c.vertical)) return 2;
    const key = hints.verticalStreamId;
    return key && b.contentDetails?.boundStreamId === key ? 1 : 0;
  };
  const sameStream = (a: Broadcast, b: Broadcast) =>
    (active.includes(a) && active.includes(b)) || Math.abs(startOf(a) - startOf(b)) <= SAME_STREAM;
  const ids = new Set(
    all
      .filter((b) => rank(b) > 0 && !all.some((o) => rank(o) > rank(b) && sameStream(o, b)))
      .map((b) => b.id),
  );
  return (b) => ids.has(b.id);
}

const titleRule = (main: string, titles: VerticalTitles) => (vertical: boolean) =>
  vertical
    ? verticalYoutubeTitle(main, {
        own: titles.verticalTitle,
        prefix: titles.verticalPrefix,
        suffix: titles.verticalSuffix,
      })
    : youtubeTitle(main);

const SET_IT_ONCE = 'Set it once: Stream page, "Stream key for the vertical broadcast", Save.';

/** What to say when a title went out and none of the broadcasts it went to is known as vertical. */
function noVerticalNote(done: BroadcastInfo[], ownTitle: string | undefined): string | null {
  const renamed = done.filter((b) => !b.failed);
  if (renamed.length === 0 || done.some((b) => b.vertical)) return null;
  const live = renamed.filter((b) => b.state === 'live').length;
  if (live > 1) {
    const all = live === 2 ? 'both' : `all ${live}`;
    return `${live} broadcasts are live and Croft cannot tell which one is vertical, so ${all} got the main title. ${SET_IT_ONCE}`;
  }
  if (!ownTitle?.trim()) return null;
  return `The title for the vertical stream was not used: Croft knows no vertical broadcast here. ${SET_IT_ONCE}`;
}

/** The same title rule for a rename outside a title push: the title for each live broadcast. */
export async function retitleLive(
  youtube: youtube_v3.Youtube,
  title: string,
  opts: VerticalHints & VerticalTitles,
): Promise<(broadcastId: string) => string> {
  const [active, upcoming] = await Promise.all([
    list(youtube, 'active'),
    list(youtube, 'upcoming'),
  ]);
  const isVertical = findVertical(active, upcoming, opts);
  const titleFor = titleRule(title, opts);
  return (id) => titleFor(active.some((b) => b.id === id && isVertical(b)));
}

function info(
  b: Broadcast,
  state: 'live' | 'scheduled',
  vertical: boolean,
  created = false,
): BroadcastInfo {
  return {
    id: b.id ?? '',
    title: b.snippet?.title ?? '',
    state,
    scheduledStartTime: b.snippet?.scheduledStartTime ?? undefined,
    url: `https://www.youtube.com/watch?v=${b.id}`,
    vertical,
    created,
  };
}

/** The broadcasts as they stand, without changing anything. */
export async function listBroadcasts(
  youtube: youtube_v3.Youtube,
  hints: VerticalHints = {},
): Promise<TitleReport> {
  const [active, upcoming, streams] = await Promise.all([
    list(youtube, 'active'),
    list(youtube, 'upcoming'),
    listStreamKeys(youtube),
  ]);
  const isVertical = findVertical(active, upcoming, hints);
  return {
    status: 'ok',
    data: {
      broadcasts: [
        ...active.map((b) => info(b, 'live', isVertical(b))),
        ...upcoming.map((b) => info(b, 'scheduled', isVertical(b))),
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

/**
 * Which broadcasts get the title. With a chosen start time: only the picked one, or one Croft
 * made that already starts then; anything else is created. Without: what is live, or else the
 * next one. Both times the vertical broadcast of the same stream comes along.
 */
function chooseTargets(
  active: Broadcast[],
  upcoming: Broadcast[],
  opts: TitleOptions,
  isVertical: (b: Broadcast) => boolean,
): Broadcast[] {
  const all = [...active, ...upcoming];
  const partnerOf = (main: Broadcast) =>
    nearest(
      all.filter(
        (b) =>
          b.id !== main.id &&
          isVertical(b) !== isVertical(main) &&
          Math.abs(startOf(b) - startOf(main)) <= SAME_STREAM,
      ),
      startOf(main),
    );
  const withPartner = (main: Broadcast) => {
    const partner = partnerOf(main);
    return partner ? [main, partner] : [main];
  };

  if (opts.broadcastId) {
    const picked = all.find((b) => b.id === opts.broadcastId);
    return picked ? withPartner(picked) : [];
  }
  if (opts.startAt) {
    // A second click reuses what Croft made for that time. Another time is another stream.
    const target = Date.parse(opts.startAt);
    const mine = upcoming.filter(
      (b) => opts.croft?.some((c) => c.id === b.id) && Math.abs(startOf(b) - target) <= SAME_STREAM,
    );
    const regular = nearest(
      mine.filter((b) => !isVertical(b)),
      target,
    );
    const vertical = nearest(mine.filter(isVertical), target);
    return [regular, vertical].filter((b) => b !== undefined);
  }
  if (active.length > 0) {
    // A vertical broadcast of this stream that has not started yet gets the title too.
    const waiting = upcoming.filter(
      (b) => isVertical(b) && active.some((a) => Math.abs(startOf(b) - startOf(a)) <= SAME_STREAM),
    );
    return [...active, ...waiting];
  }
  const due = upcoming
    .filter((b) => startOf(b) >= Date.now() - OVERDUE)
    .sort((a, b) => startOf(a) - startOf(b));
  const next = due.find((b) => !isVertical(b)) ?? due[0];
  return next ? withPartner(next) : [];
}

export async function applyTitle(
  youtube: youtube_v3.Youtube,
  request: TitleOptions,
): Promise<TitleReport> {
  let opts = request;
  const titleFor = titleRule(opts.title, opts);
  const [active, upcoming] = await Promise.all([
    list(youtube, 'active'),
    list(youtube, 'upcoming'),
  ]);
  const live = active.length > 0;
  const later = opts.startAt !== undefined && opts.startAt !== '';
  const isVertical = findVertical(active, upcoming, opts);
  // A live broadcast keeps its title when a later time is chosen, even if it was picked.
  if (later && active.some((b) => b.id === opts.broadcastId)) {
    opts = { ...opts, broadcastId: undefined };
  }
  // With a time, nothing moves that was neither picked nor made by Croft, and nothing live.
  const current = chooseTargets(active, upcoming, opts, isVertical).filter(
    (b) =>
      !later ||
      (!active.includes(b) &&
        (b.id === opts.broadcastId || !!opts.croft?.some((c) => c.id === b.id))),
  );
  const notes: string[] = [];
  const broadcasts: BroadcastInfo[] = [];
  let failed = false;
  const picked = current.find((b) => b.id === opts.broadcastId);
  if (opts.broadcastId && !picked) {
    failed = true;
    notes.push('The broadcast you picked is gone. Press Refresh and pick again.');
  }
  if (live && later) notes.push('You are live: the live broadcast keeps its title.');
  if (later && !opts.broadcastId && current.length > 0) {
    notes.push('Already scheduled around that time: the start time is unchanged.');
  }

  for (const b of current) {
    const isLive = active.includes(b);
    const snippet = {
      ...b.snippet,
      title: titleFor(isVertical(b)),
      // Only a picked broadcast is moved to another time.
      ...(later && opts.broadcastId
        ? { scheduledStartTime: new Date(opts.startAt as string).toISOString() }
        : {}),
    };
    const state = isLive ? 'live' : 'scheduled';
    const entry = (broadcast: Broadcast) => info(broadcast, state, isVertical(b));
    try {
      await youtube.liveBroadcasts.update({
        part: ['snippet'],
        requestBody: { id: b.id, snippet },
      });
      broadcasts.push(entry({ ...b, snippet }));
    } catch (err) {
      failed = true;
      notes.push(`Could not rename "${b.snippet?.title}": ${(err as Error).message}`);
      broadcasts.push({ ...entry(b), failed: true });
    }
  }

  let streams: StreamKeyInfo[] = [];
  let newVerticalBroadcastId: string | undefined;
  const created: CroftBroadcast[] = [];
  try {
    streams = await listStreamKeys(youtube);
  } catch (err) {
    notes.push(`Could not list stream keys: ${(err as Error).message}`);
  }

  // A chosen time is a request to schedule; "now" only creates when asked to and not yet live.
  if (!opts.broadcastId && (later || (!live && opts.createIfNone))) {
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
      try {
        const { broadcast, note } = await create(youtube, opts, titleFor(vertical), streamId);
        if (note) notes.push(note);
        if (broadcast.id) created.push({ id: broadcast.id, vertical });
        // Marking a later one must not take the mark off the vertical broadcast that is live.
        if (vertical && !live) newVerticalBroadcastId = broadcast.id ?? undefined;
        broadcasts.push(info(broadcast, 'scheduled', vertical, true));
        if (later) notes.push(`Scheduled "${titleFor(vertical)}" for later.`);
      } catch (err) {
        failed = true;
        notes.push(`Could not create the broadcast: ${(err as Error).message}`);
      }
    }
  }

  const note = noVerticalNote(broadcasts, opts.verticalTitle);
  if (note) notes.push(note);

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
      otherScheduled: upcoming.filter((b) => !current.includes(b)).length,
    },
    newVerticalBroadcastId,
    created,
  };
}
