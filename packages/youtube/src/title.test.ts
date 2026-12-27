import type { youtube_v3 } from '@googleapis/youtube';
import { describe, expect, it, vi } from 'vitest';
import { applyTitle, listStreamKeys, youtubeTitle } from './title.js';

const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
const broadcast = (id: string, scheduled = inHours(1), title = 'old') => ({
  id,
  snippet: { title, scheduledStartTime: scheduled, description: 'keep me' },
});

function fake(active: unknown[], upcoming: unknown[], streams = [stream('s1'), stream('s2')]) {
  let n = 0;
  const api = {
    liveBroadcasts: {
      list: vi.fn(async ({ broadcastStatus }) => ({
        data: { items: broadcastStatus === 'active' ? active : upcoming },
      })),
      update: vi.fn(async (_: unknown) => ({ data: {} })),
      insert: vi.fn(async ({ requestBody }) => {
        n += 1;
        return { data: { id: `new${n}`, snippet: requestBody.snippet } };
      }),
      bind: vi.fn(async (_: unknown) => ({ data: {} })),
    },
    liveStreams: { list: vi.fn(async (_: unknown) => ({ data: { items: streams } })) },
  };
  return { api, youtube: api as unknown as youtube_v3.Youtube };
}
function stream(id: string) {
  return { id, snippet: { title: `key ${id}` }, contentDetails: { isReusable: true } };
}

describe('youtubeTitle', () => {
  it('drops angle brackets and stops at 100 characters', () => {
    expect(youtubeTitle('<b>hi</b>')).toBe('bhi/b');
    expect([...youtubeTitle('😀'.repeat(150))]).toHaveLength(100);
  });
});

describe('applyTitle', () => {
  it('renames every live broadcast, marks the Shorts one and keeps the rest of the snippet', async () => {
    const { api, youtube } = fake([broadcast('a'), broadcast('v')], [broadcast('later')]);
    const report = await applyTitle(youtube, {
      title: 'New',
      createIfNone: true,
      verticalBroadcastId: 'v',
    });

    expect(report.status).toBe('ok');
    const sent = api.liveBroadcasts.update.mock.calls.map(
      ([c]) => (c as { requestBody: { id: string; snippet: Record<string, unknown> } }).requestBody,
    );
    expect(sent.map((s) => [s.id, s.snippet.title])).toEqual([
      ['a', 'New'],
      ['v', 'New [Shorts]'],
    ]);
    expect(sent[0].snippet.description).toBe('keep me');
    expect(api.liveBroadcasts.insert).not.toHaveBeenCalled();
    expect(report.data.otherScheduled).toBe(1);
  });

  it('creates a scheduled broadcast for now and attaches a reusable stream key', async () => {
    const { api, youtube } = fake([], []);
    const report = await applyTitle(youtube, { title: 'Go', createIfNone: true });

    const body = api.liveBroadcasts.insert.mock.calls[0][0].requestBody;
    expect(body.status).toEqual({ privacyStatus: 'public', selfDeclaredMadeForKids: false });
    expect(Date.parse(body.snippet.scheduledStartTime)).toBeGreaterThan(Date.now());
    expect(api.liveBroadcasts.bind).toHaveBeenCalledWith({
      id: 'new1',
      streamId: 's1',
      part: ['id'],
    });
    expect(report.data.broadcasts[0]).toMatchObject({
      id: 'new1',
      state: 'scheduled',
      created: true,
      url: 'https://www.youtube.com/watch?v=new1',
    });
  });

  it('creates nothing unless asked, and says so', async () => {
    const { api, youtube } = fake([], []);
    const report = await applyTitle(youtube, { title: 'Go' });
    expect(api.liveBroadcasts.insert).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'failed' });
    expect(report.detail).toContain('no live or scheduled broadcast');
  });

  it('uses the chosen time, and leaves a broadcast far from it alone', async () => {
    const { api, youtube } = fake([], [broadcast('nextweek', inHours(170))]);
    const startAt = inHours(48);
    await applyTitle(youtube, { title: 'Later', createIfNone: true, startAt, privacy: 'unlisted' });

    expect(api.liveBroadcasts.update).not.toHaveBeenCalled();
    const body = api.liveBroadcasts.insert.mock.calls[0][0].requestBody;
    expect(body.snippet.scheduledStartTime).toBe(startAt);
    expect(body.status.privacyStatus).toBe('unlisted');
  });

  const updated = (api: ReturnType<typeof fake>['api']) =>
    api.liveBroadcasts.update.mock.calls.map(
      ([c]) =>
        (
          c as {
            requestBody: { id: string; snippet: { title: string; scheduledStartTime: string } };
          }
        ).requestBody,
    );
  const several = () => [
    broadcast('tonight', inHours(3)),
    broadcast('nearby', inHours(47)),
    broadcast('friday', inHours(60)),
  ];

  it('never moves or renames a broadcast it did not make when a time is chosen', async () => {
    const { api, youtube } = fake([], several());
    const report = await applyTitle(youtube, { title: 'Later', startAt: inHours(48) });
    expect(api.liveBroadcasts.update).not.toHaveBeenCalled();
    expect(api.liveBroadcasts.insert).toHaveBeenCalledTimes(1);
    expect(report.created).toEqual([{ id: 'new1', vertical: false }]);
    expect(report.data.otherScheduled).toBe(3);
  });

  /** One channel across several pushes: what Croft creates is there the next time. */
  function channel() {
    const upcoming: ReturnType<typeof broadcast>[] = [];
    const { api, youtube } = fake([], upcoming);
    const croft: { id: string; vertical: boolean }[] = [];
    const push = async (startAt: string, extra: Partial<Parameters<typeof applyTitle>[1]> = {}) => {
      const report = await applyTitle(youtube, { title: 'Stream', startAt, croft, ...extra });
      for (const made of report.created ?? []) {
        croft.push(made);
        const sent = api.liveBroadcasts.insert.mock.calls[croft.length - 1][0].requestBody.snippet;
        upcoming.push(broadcast(made.id, sent.scheduledStartTime, sent.title));
      }
      return report;
    };
    const times = () => upcoming.map((b) => b.snippet.scheduledStartTime);
    return { api, push, times };
  }

  it('keeps Monday where it is when Wednesday is scheduled, with and without a vertical one', async () => {
    const [monday, wednesday] = [inHours(24), inHours(72)];
    for (const createVertical of [false, true]) {
      const { api, push, times } = channel();
      await push(monday, { createVertical });
      await push(wednesday, { createVertical });
      expect(api.liveBroadcasts.update).not.toHaveBeenCalled();
      expect(times()).toEqual(
        createVertical ? [monday, monday, wednesday, wednesday] : [monday, wednesday],
      );
    }
  });

  it('makes no duplicate for the same time again, and does not move it for a near one', async () => {
    const startAt = inHours(24);
    const { api, push, times } = channel();
    await push(startAt, { createVertical: true });
    await push(startAt, { createVertical: true, title: 'Better' });
    await push(inHours(24.5), { createVertical: true });
    expect(api.liveBroadcasts.insert).toHaveBeenCalledTimes(2);
    expect(times()).toEqual([startAt, startAt]);
    expect(updated(api).every((b) => b.snippet.scheduledStartTime === startAt)).toBe(true);
  });

  it('moves a picked broadcast together with its vertical partner', async () => {
    const [monday, tuesday] = [inHours(24), inHours(48)];
    const { api, push } = channel();
    await push(monday, { createVertical: true });
    await push(tuesday, { broadcastId: 'new1' });
    expect(updated(api).map((b) => [b.id, b.snippet.scheduledStartTime])).toEqual([
      ['new1', tuesday],
      ['new2', tuesday],
    ]);
    expect(api.liveBroadcasts.insert).toHaveBeenCalledTimes(2);
  });

  it('keeps the live title and schedules new ones when live and a later time is chosen', async () => {
    const { api, youtube } = fake([broadcast('a'), broadcast('v')], [broadcast('later')]);
    const report = await applyTitle(youtube, {
      title: 'Next week',
      startAt: inHours(168),
      createVertical: true,
      verticalBroadcastId: 'v',
      verticalStreamId: 's2',
    });
    expect(api.liveBroadcasts.update).not.toHaveBeenCalled();
    expect(api.liveBroadcasts.insert.mock.calls.map(([c]) => c.requestBody.snippet.title)).toEqual([
      'Next week',
      'Next week [Shorts]',
    ]);
    expect(report.status).toBe('ok');
    expect(report.detail).toContain('keeps its title');
    // The live vertical broadcast stays the marked one.
    expect(report.newVerticalBroadcastId).toBeUndefined();
  });

  it('with a time, leaves a live pick and a vertical partner Croft did not make alone', async () => {
    const live = fake([broadcast('a')], []);
    await applyTitle(live.youtube, { title: 'x', startAt: inHours(48), broadcastId: 'a' });
    expect(live.api.liveBroadcasts.update).not.toHaveBeenCalled();
    expect(live.api.liveBroadcasts.insert).toHaveBeenCalledTimes(1);

    const pick = fake([], [broadcast('p', inHours(3)), broadcast('v', inHours(3))]);
    await applyTitle(pick.youtube, {
      title: 'x',
      startAt: inHours(48),
      broadcastId: 'p',
      verticalBroadcastId: 'v',
    });
    expect(updated(pick.api).map((b) => b.id)).toEqual(['p']);
  });

  it('with nothing live, renames only the next broadcast and its vertical one', async () => {
    const { api, youtube } = fake(
      [],
      [
        broadcast('stale', inHours(-30)),
        broadcast('after', inHours(20)),
        broadcast('next', inHours(2)),
        broadcast('nextV', inHours(2.5)),
      ],
    );
    await applyTitle(youtube, { title: 'New', verticalBroadcastId: 'nextV' });
    expect(updated(api).map((b) => [b.id, b.snippet.title])).toEqual([
      ['next', 'New'],
      ['nextV', 'New [Shorts]'],
    ]);
  });

  it('when live, also titles the vertical broadcast of this stream that has not started', async () => {
    const { api, youtube } = fake(
      [broadcast('a', inHours(0))],
      [broadcast('v', inHours(0.2)), broadcast('tomorrow', inHours(23))],
    );
    await applyTitle(youtube, { title: 'New', verticalBroadcastId: 'v' });
    expect(updated(api).map((b) => b.id)).toEqual(['a', 'v']);
  });

  it('creates the vertical broadcast only on its own stream key, and remembers it', async () => {
    const { api, youtube } = fake([], [broadcast('regular')]);
    const report = await applyTitle(youtube, {
      title: 'Both',
      createIfNone: true,
      createVertical: true,
      verticalStreamId: 's2',
    });

    expect(api.liveBroadcasts.insert).toHaveBeenCalledTimes(1);
    expect(api.liveBroadcasts.insert.mock.calls[0][0].requestBody.snippet.title).toBe(
      'Both [Shorts]',
    );
    expect(api.liveBroadcasts.bind).toHaveBeenCalledWith({
      id: 'new1',
      streamId: 's2',
      part: ['id'],
    });
    expect(report.newVerticalBroadcastId).toBe('new1');
  });

  it('reports a refused creation with YouTube’s reason', async () => {
    const { api, youtube } = fake([], []);
    api.liveBroadcasts.insert.mockRejectedValueOnce(new Error('liveStreamingNotEnabled'));
    const report = await applyTitle(youtube, { title: 'x', createIfNone: true });
    expect(report.status).toBe('failed');
    expect(report.detail).toContain('liveStreamingNotEnabled');
  });

  it('never asks for the part that holds the secret stream key', async () => {
    const { api, youtube } = fake([], []);
    await listStreamKeys(youtube);
    expect(api.liveStreams.list.mock.calls[0][0]).toMatchObject({
      part: ['id', 'snippet', 'contentDetails'],
    });
  });
});
