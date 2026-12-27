/**
 * The two places a go-live post can be sent (STREAM-34). Bluesky: AT Protocol XRPC with an app
 * password. Mastodon: REST API with an access token (scope write:statuses). Both server addresses
 * are typed by the streamer, so every request goes through the SSRF guard.
 */
import { randomInt } from 'node:crypto';
import { guardedFetch } from '@streamtool/shared/net-guard';

const TIMEOUT_MS = 10_000;
export const NETWORKS = ['bluesky', 'mastodon'] as const;
export type NetworkName = (typeof NETWORKS)[number];

export type NetworkConfig = Record<string, unknown>;

export class SocialError extends Error {
  /** A permanent error (bad password, rejected text) is not worth retrying. */
  constructor(
    message: string,
    public readonly permanent = false,
  ) {
    super(message);
  }
}

export interface Network {
  /** Characters a post may have, and how this network counts them. */
  limit: number;
  length(text: string): number;
  isConfigured(config: NetworkConfig): boolean;
  /** A key chosen before sending, so a retry cannot post twice. */
  newRecordKey(broadcastId: string): string;
  post(config: NetworkConfig, text: string, recordKey: string): Promise<string>;
  /** Returns the id of the post as it now stands (Bluesky replaces the post). */
  update(config: NetworkConfig, remoteId: string, text: string, recordKey: string): Promise<string>;
  remove(config: NetworkConfig, remoteId: string): Promise<void>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function baseUrl(raw: string): string {
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, '');
}

async function call(
  service: string,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  okStatuses: number[] = [],
): Promise<Record<string, unknown>> {
  let res: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    res = await guardedFetch(url, {
      ...init,
      // A redirect would resend the password or token to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new SocialError(`${service}: ${(err as Error).message}`);
  }
  if (!res.ok && !okStatuses.includes(res.status)) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    const permanent = res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status);
    throw new SocialError(`${service} answered ${res.status}: ${body}`, permanent);
  }
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

// --- Bluesky ---

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

/** AT Protocol record key: a sortable timestamp id (microseconds plus 10 random bits). */
export function newTid(now = Date.now()): string {
  let n = (BigInt(now) * 1000n) << 10n;
  n |= BigInt(randomInt(1024));
  let out = '';
  for (let i = 0; i < 13; i++) {
    out = TID_ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

/** Makes URLs clickable: Bluesky marks them by UTF-8 byte offset. */
export function linkFacets(text: string) {
  return [...text.matchAll(/https?:\/\/[^\s]+/g)].map((m) => {
    // Punctuation after an address is not part of it.
    const uri = m[0].replace(/[.,;:!?)\]'"]+$/, '');
    const byteStart = Buffer.byteLength(text.slice(0, m.index), 'utf8');
    return {
      index: { byteStart, byteEnd: byteStart + Buffer.byteLength(uri, 'utf8') },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
    };
  });
}

async function blueskySession(config: NetworkConfig) {
  const service = baseUrl(str(config.service) || 'https://bsky.social');
  const session = await call('Bluesky', `${service}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      identifier: str(config.identifier).replace(/^@/, ''),
      password: str(config.appPassword),
    }),
  });
  const { accessJwt, did } = session as { accessJwt?: string; did?: string };
  if (!accessJwt || !did) throw new SocialError('Bluesky login returned no session', true);
  const repo = (method: string, body: Record<string, unknown>) =>
    call('Bluesky', `${service}/xrpc/com.atproto.repo.${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessJwt}` },
      body: JSON.stringify({ repo: did, collection: 'app.bsky.feed.post', ...body }),
    });
  return { repo, did };
}

const rkeyOf = (uri: string) => uri.split('/').pop() ?? '';

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

function blueskyRecord(text: string, createdAt: Date) {
  return {
    $type: 'app.bsky.feed.post',
    text,
    facets: linkFacets(text),
    createdAt: createdAt.toISOString(),
  };
}

/** The creation time inside a TID, so a replaced post keeps its place in the timeline. */
function tidTime(tid: string): Date {
  let n = 0n;
  for (const c of tid) n = (n << 5n) | BigInt(Math.max(0, TID_ALPHABET.indexOf(c)));
  return new Date(Number((n >> 10n) / 1000n));
}

const bluesky: Network = {
  limit: 300,
  // The lexicon allows 300 graphemes and 3000 UTF-8 bytes; emoji can reach the second first.
  length: (text) =>
    Math.max([...graphemes.segment(text)].length, Math.ceil(Buffer.byteLength(text) / 10)),
  isConfigured: (c) => Boolean(str(c.identifier) && str(c.appPassword)),
  newRecordKey: () => newTid(),
  async post(config, text, recordKey) {
    const { repo, did } = await blueskySession(config);
    // putRecord with a key chosen beforehand: a retry overwrites instead of posting twice.
    await repo('putRecord', { rkey: recordKey, record: blueskyRecord(text, tidTime(recordKey)) });
    return `at://${did}/app.bsky.feed.post/${recordKey}`;
  },
  async update(config, remoteId, text, recordKey) {
    // The Bluesky app does not show edits, so the post is replaced: new one first, then delete.
    const { repo, did } = await blueskySession(config);
    const createdAt = tidTime(rkeyOf(remoteId));
    const rkey = `${recordKey.slice(0, 12)}${recordKey.endsWith('2') ? '3' : '2'}`;
    await repo('putRecord', { rkey, record: blueskyRecord(text, createdAt) });
    await repo('deleteRecord', { rkey: rkeyOf(remoteId) });
    return `at://${did}/app.bsky.feed.post/${rkey}`;
  },
  async remove(config, remoteId) {
    const { repo } = await blueskySession(config);
    await repo('deleteRecord', { rkey: rkeyOf(remoteId) });
  },
};

// --- Mastodon ---

const VISIBILITIES = ['public', 'unlisted', 'private', 'direct'];

function mastodonApi(config: NetworkConfig) {
  const url = `${baseUrl(str(config.instanceUrl))}/api/v1/statuses`;
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${str(config.accessToken)}`,
  };
  return { url, headers };
}

const mastodon: Network = {
  limit: 500,
  // Mastodon counts every link as 23 characters.
  length: (text) => [...text.replace(/https?:\/\/[^\s]+/g, 'x'.repeat(23))].length,
  isConfigured: (c) => Boolean(str(c.instanceUrl) && str(c.accessToken)),
  newRecordKey: (broadcastId) => `croft-${broadcastId}`,
  async post(config, text, recordKey) {
    const { url, headers } = mastodonApi(config);
    const visibility = str(config.visibility).toLowerCase();
    const body = await call('Mastodon', url, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': recordKey },
      body: JSON.stringify({
        status: text,
        visibility: VISIBILITIES.includes(visibility) ? visibility : 'public',
      }),
    });
    if (typeof body.id !== 'string') throw new SocialError('Mastodon returned no post id', true);
    return body.id;
  },
  async update(config, remoteId, text) {
    const { url, headers } = mastodonApi(config);
    await call('Mastodon', `${url}/${encodeURIComponent(remoteId)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ status: text }),
    });
    return remoteId;
  },
  async remove(config, remoteId) {
    const { url, headers } = mastodonApi(config);
    // Already deleted by hand counts as done.
    await call(
      'Mastodon',
      `${url}/${encodeURIComponent(remoteId)}`,
      { method: 'DELETE', headers },
      [404],
    );
  },
};

export const NETWORK_CLIENTS: Record<NetworkName, Network> = { bluesky, mastodon };
