import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.mock('@streamtool/shared/net-guard', () => ({
  guardedFetch: (...args: unknown[]) => fetchMock(...args),
}));

const { NETWORK_CLIENTS, linkFacets, newTid, SocialError } = await import('./networks.js');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: url as string,
    method: init.method as string,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(init.body as string) : undefined,
    redirect: init.redirect as string,
  }));

const bsky = { identifier: '@me.bsky.social', appPassword: 'test-app-password' };
const masto = { instanceUrl: 'social.example/', accessToken: 'test-token' };

beforeEach(() => fetchMock.mockReset());

describe('Bluesky', () => {
  const session = () => json({ accessJwt: 'jwt', did: 'did:plc:abc' });

  it('logs in and writes the post under the key chosen beforehand', async () => {
    fetchMock.mockResolvedValueOnce(session()).mockResolvedValueOnce(json({}));
    const key = newTid(Date.UTC(2026, 0, 2));
    const uri = await NETWORK_CLIENTS.bluesky.post(bsky, 'hi https://a.example', key);

    expect(uri).toBe(`at://did:plc:abc/app.bsky.feed.post/${key}`);
    const [login, put] = calls();
    expect(login.url).toBe('https://bsky.social/xrpc/com.atproto.server.createSession');
    expect(login.body.identifier).toBe('me.bsky.social');
    expect(login.redirect).toBe('error');
    expect(put.url).toContain('com.atproto.repo.putRecord');
    expect(put.headers.authorization).toBe('Bearer jwt');
    expect(put.body).toMatchObject({ repo: 'did:plc:abc', rkey: key });
    expect(put.body.record.createdAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('marks links by UTF-8 byte offset', () => {
    const [facet] = linkFacets('🔴 go https://a.example/x now');
    expect(facet.index).toEqual({ byteStart: 8, byteEnd: 8 + 'https://a.example/x'.length });
  });

  it('replaces the post on update: new one first, same time, then delete', async () => {
    fetchMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({}));
    const key = newTid();
    const uri = await NETWORK_CLIENTS.bluesky.update(
      bsky,
      `at://did:plc:abc/app.bsky.feed.post/${key}`,
      'over',
      key,
    );
    const [, put, del] = calls();
    expect(put.body.rkey).not.toBe(key);
    expect(del.url).toContain('deleteRecord');
    expect(del.body.rkey).toBe(key);
    expect(uri.endsWith(put.body.rkey)).toBe(true);
  });

  it('treats a wrong password as permanent and a server error as worth retrying', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'AuthenticationRequired' }, 401));
    await expect(NETWORK_CLIENTS.bluesky.post(bsky, 'x', 'k')).rejects.toMatchObject({
      permanent: true,
    });
    fetchMock.mockResolvedValueOnce(json({}, 502));
    const err = await NETWORK_CLIENTS.bluesky.post(bsky, 'x', 'k').catch((e) => e);
    expect(err).toBeInstanceOf(SocialError);
    expect(err.permanent).toBe(false);
  });
});

describe('Mastodon', () => {
  it('posts with an idempotency key so a retry cannot post twice', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '42' }));
    await expect(NETWORK_CLIENTS.mastodon.post(masto, 'live', 'croft-b1')).resolves.toBe('42');
    const [post] = calls();
    expect(post.url).toBe('https://social.example/api/v1/statuses');
    expect(post.headers['idempotency-key']).toBe('croft-b1');
    expect(post.body).toEqual({ status: 'live', visibility: 'public' });
  });

  it('edits and deletes; an already deleted post counts as deleted', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '42' })).mockResolvedValueOnce(json({}, 404));
    await NETWORK_CLIENTS.mastodon.update(masto, '42', 'over', 'k');
    await NETWORK_CLIENTS.mastodon.remove(masto, '42');
    expect(calls().map((c) => c.method)).toEqual(['PUT', 'DELETE']);
  });
});
