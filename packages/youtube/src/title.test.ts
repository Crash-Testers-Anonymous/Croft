import type { youtube_v3 } from '@googleapis/youtube';
import { describe, expect, it, vi } from 'vitest';
import { applyTitle, listBroadcasts, listStreamKeys, retitleLive } from './title.js';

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

describe('the vertical broadcast and its title', () => {
  /** A broadcast as the API answers with part contentDetails: bound to a stream key. */
  const bound = (id: string, boundStreamId: string, scheduled = inHours(0)) => ({
    ...broadcast(id, scheduled),
    contentDetails: { boundStreamId },
  });
  const titles = (api: ReturnType<typeof fake>['api']) =>
    api.liveBroadcasts.update.mock.calls.map(([c]) => {
      const { id, snippet } = (c as { requestBody: { id: string; snippet: { title: string } } })
        .requestBody;
      return [id, snippet.title];
    });
  const twoLive = () => [bound('wide', 's1'), bound('tall', 's2')];

  it('recognises it by the stream key it is bound to', async () => {
    const { api, youtube } = fake(twoLive(), []);
    const report = await applyTitle(youtube, { title: 'New', verticalStreamId: 's2' });
    expect(titles(api)).toEqual([
      ['wide', 'New'],
      ['tall', 'New [Shorts]'],
    ]);
    expect(report.data.broadcasts.map((b) => [b.title, b.vertical])).toEqual([
      ['New', false],
      ['New [Shorts]', true],
    ]);
    expect(api.liveBroadcasts.list.mock.calls[0][0]).toMatchObject({
      part: expect.arrayContaining(['contentDetails']),
    });
    // Only the snippet is sent back.
    expect(api.liveBroadcasts.update.mock.calls[0][0]).toMatchObject({ part: ['snippet'] });
    expect(report.detail).toBeUndefined();
  });

  it('gives it the own title exactly, or the saved prefix and suffix', async () => {
    const own = fake(twoLive(), []);
    const request = { title: 'New', verticalStreamId: 's2', verticalPrefix: 'V: ' };
    await applyTitle(own.youtube, { ...request, verticalTitle: 'Only tall' });
    expect(titles(own.api)).toEqual([
      ['wide', 'New'],
      ['tall', 'Only tall'],
    ]);
    const affixed = fake(twoLive(), []);
    await applyTitle(affixed.youtube, { ...request, verticalSuffix: '' });
    expect(titles(affixed.api)[1]).toEqual(['tall', 'V: New']);
  });

  it('prefers the broadcast picked by hand over the stream key, for the same stream', async () => {
    const { api, youtube } = fake(twoLive(), []);
    await applyTitle(youtube, {
      title: 'New',
      verticalStreamId: 's2',
      verticalBroadcastId: 'wide',
    });
    expect(titles(api)).toEqual([
      ['wide', 'New [Shorts]'],
      ['tall', 'New'],
    ]);
  });

  it('prefers the one Croft made as vertical over the stream key', async () => {
    const { api, youtube } = fake(twoLive(), []);
    await applyTitle(youtube, {
      title: 'New',
      verticalStreamId: 's2',
      croft: [{ id: 'wide', vertical: true }],
    });
    expect(titles(api).map(([, t]) => t)).toEqual(['New [Shorts]', 'New']);
  });

  it('ignores a picked broadcast that is gone', async () => {
    const { api, youtube } = fake(twoLive(), []);
    const report = await applyTitle(youtube, {
      title: 'New',
      verticalStreamId: 's2',
      verticalBroadcastId: 'lastweek',
    });
    expect(titles(api)[1]).toEqual(['tall', 'New [Shorts]']);
    expect(report.status).toBe('ok');
  });

  it('keeps every scheduled vertical one recognised when another one is picked', async () => {
    const startAt = inHours(72);
    const upcoming = [
      bound('mon', 's1', inHours(2)),
      bound('monTall', 's2', inHours(2)),
      bound('wedTall', 's2', startAt),
    ];
    const { youtube } = fake([], upcoming);
    const report = await listBroadcasts(youtube, {
      verticalStreamId: 's2',
      verticalBroadcastId: 'wedTall',
    });
    expect(report.data.broadcasts.map((b) => b.vertical)).toEqual([false, true, true]);
  });

  it('with nothing live, names the next one and its bound vertical one', async () => {
    const at = inHours(2);
    const { api, youtube } = fake([], [bound('next', 's1', at), bound('nextTall', 's2', at)]);
    await applyTitle(youtube, { title: 'New', verticalStreamId: 's2' });
    expect(titles(api)).toEqual([
      ['next', 'New'],
      ['nextTall', 'New [Shorts]'],
    ]);
  });

  it('gives both the main title when neither is known, and says how to fix that', async () => {
    const { api, youtube } = fake(twoLive(), []);
    const report = await applyTitle(youtube, { title: 'New' });
    expect(titles(api).map(([, t]) => t)).toEqual(['New', 'New']);
    expect(report.status).toBe('ok');
    expect(report.detail).toContain('Stream key for the vertical broadcast');
  });

  it('speaks of both only when both really got it', async () => {
    const refused = fake(twoLive(), []);
    refused.api.liveBroadcasts.update.mockRejectedValueOnce(new Error('no'));
    expect((await applyTitle(refused.youtube, { title: 'New' })).detail).not.toContain('both');
    // The vertical one of this stream is known: it has not started yet.
    const waiting = fake(twoLive(), [bound('soon', 's3')]);
    const report = await applyTitle(waiting.youtube, { title: 'New', verticalStreamId: 's3' });
    expect(titles(waiting.api)).toContainEqual(['soon', 'New [Shorts]']);
    expect(report.detail).toBeUndefined();
    const three = fake([...twoLive(), bound('third', 's3')], []);
    expect((await applyTitle(three.youtube, { title: 'New' })).detail).toContain('all 3 got');
  });

  it('says so when a typed vertical title went nowhere', async () => {
    const own = { title: 'New', verticalTitle: 'Tall' };
    const alone = fake([], [bound('next', 's1', inHours(2))]);
    expect((await applyTitle(alone.youtube, own)).detail).toContain('was not used');
    const known = fake(twoLive(), []);
    const report = await applyTitle(known.youtube, { ...own, verticalStreamId: 's2' });
    expect(report.detail).toBeUndefined();
  });

  it('does not speak of both when only a picked broadcast is renamed', async () => {
    const { youtube } = fake(twoLive(), []);
    const report = await applyTitle(youtube, { title: 'New', broadcastId: 'wide' });
    expect(report.detail).toBeUndefined();
  });

  it('schedules Monday and Wednesday without moving either, with bound stream keys', async () => {
    const [monday, wednesday] = [inHours(24), inHours(72)];
    const upcoming: unknown[] = [];
    const { api, youtube } = fake([], upcoming);
    api.liveBroadcasts.bind.mockImplementation(async (call) => {
      const { id, streamId } = call as { id: string; streamId: string };
      const made = Number(id.slice(3)) - 1;
      const { scheduledStartTime, title } =
        api.liveBroadcasts.insert.mock.calls[made][0].requestBody.snippet;
      upcoming.push({
        ...bound(id, streamId, scheduledStartTime),
        snippet: { title, scheduledStartTime },
      });
      return { data: {} };
    });
    const push = (startAt: string) =>
      applyTitle(youtube, { title: 'S', startAt, createVertical: true, verticalStreamId: 's2' });
    await push(monday);
    await push(wednesday);
    expect(api.liveBroadcasts.update).not.toHaveBeenCalled();
    expect(api.liveBroadcasts.insert.mock.calls.map(([c]) => c.requestBody.snippet)).toEqual([
      { title: 'S', scheduledStartTime: monday },
      { title: 'S [Shorts]', scheduledStartTime: monday },
      { title: 'S', scheduledStartTime: wednesday },
      { title: 'S [Shorts]', scheduledStartTime: wednesday },
    ]);
  });

  it('uses the same rule without a title push', async () => {
    const { youtube } = fake(twoLive(), []);
    const titleFor = await retitleLive(youtube, 'New', {
      verticalStreamId: 's2',
      verticalSuffix: ' (tall)',
    });
    expect([titleFor('wide'), titleFor('tall')]).toEqual(['New', 'New (tall)']);
  });
});
