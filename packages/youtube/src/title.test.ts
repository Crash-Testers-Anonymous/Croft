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

  it('moves the broadcast it finds to the chosen time instead of making a second one', async () => {
    const { api, youtube } = fake([], [broadcast('mine', inHours(47))]);
    const startAt = inHours(48);
    await applyTitle(youtube, { title: 'Later', createIfNone: true, startAt });

    expect(api.liveBroadcasts.insert).not.toHaveBeenCalled();
    const sent = api.liveBroadcasts.update.mock.calls[0][0] as {
      requestBody: { snippet: { scheduledStartTime: string } };
    };
    expect(sent.requestBody.snippet.scheduledStartTime).toBe(startAt);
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
