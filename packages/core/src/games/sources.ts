/**
 * Where the emote and Pokemon games get their material: fetched when a round starts, never
 * committed to this repo. The API addresses can be overridden to point at a local fake.
 */
import { type CustomEmote, createLogger } from '@streamtool/shared';

const log = createLogger('core');
const TIMEOUT_MS = 8_000;
const sevenTvUrl = () => process.env.SEVENTV_API_URL ?? 'https://7tv.io/v3';
const bttvUrl = () => process.env.BTTV_API_URL ?? 'https://api.betterttv.net/3';
const bttvCdnUrl = () => process.env.BTTV_CDN_URL ?? 'https://cdn.betterttv.net';
const pokeApiUrl = () => process.env.POKEAPI_URL ?? 'https://pokeapi.co/api/v2';

async function getJson<T>(url: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    log.warn('could not load game material', { error: err, host: new URL(url).host });
    return fallback;
  }
}

/** Where a fetched emote came from: the overlay service fetches `trusted` addresses directly and
 * puts a streamer's own through the SSRF guard. */
export interface GameEmote extends CustomEmote {
  trusted?: boolean;
}

type SevenTvEmote = { name: string; data?: { host?: { url?: string } } };
type BttvEmote = { id: string; code: string };

const sevenTv = (list: SevenTvEmote[] | undefined): GameEmote[] =>
  (list ?? []).flatMap((e) => {
    const host = e.data?.host?.url;
    if (!host) return [];
    const base = host.startsWith('//') ? `https:${host}` : host;
    return [{ name: e.name, url: `${base}/4x.webp`, trusted: true }];
  });

const bttv = (list: BttvEmote[] | undefined): GameEmote[] =>
  (list ?? [])
    // Text smileys such as ":tf:" are not something anyone can name.
    .filter((e) => /^\w+$/.test(e.code))
    .map((e) => ({ name: e.code, url: `${bttvCdnUrl()}/emote/${e.id}/3x`, trusted: true }));

/** The streamer's own list, plus the channel's and the global 7TV and BTTV emotes. */
export async function loadEmotes(
  custom: CustomEmote[],
  twitchId: string | null,
): Promise<GameEmote[]> {
  // Rebuilt field by field: nothing typed into the settings can mark itself trusted.
  if (custom.length > 0) return custom.map(({ name, url }) => ({ name, url }));
  const [global7, globalBttv, channel7, channelBttv] = await Promise.all([
    getJson<{ emotes?: SevenTvEmote[] }>(`${sevenTvUrl()}/emote-sets/global`, {}),
    getJson<BttvEmote[]>(`${bttvUrl()}/cached/emotes/global`, []),
    twitchId
      ? getJson<{ emote_set?: { emotes?: SevenTvEmote[] } }>(
          `${sevenTvUrl()}/users/twitch/${encodeURIComponent(twitchId)}`,
          {},
        )
      : {},
    twitchId
      ? getJson<{ channelEmotes?: BttvEmote[]; sharedEmotes?: BttvEmote[] }>(
          `${bttvUrl()}/cached/users/twitch/${encodeURIComponent(twitchId)}`,
          {},
        )
      : {},
  ]);
  const channel = [
    ...sevenTv((channel7 as { emote_set?: { emotes?: SevenTvEmote[] } }).emote_set?.emotes),
    ...bttv((channelBttv as { channelEmotes?: BttvEmote[] }).channelEmotes),
    ...bttv((channelBttv as { sharedEmotes?: BttvEmote[] }).sharedEmotes),
  ];
  // Viewers know their own channel's emotes best, so prefer those when there are any.
  return channel.length > 0 ? channel : [...sevenTv(global7.emotes), ...bttv(globalBttv)];
}

export interface Species {
  id: number;
  name: string;
}

let species: Species[] | null = null;

/** Cached for the life of the process; a failed fetch is not cached. */
export async function loadSpecies(): Promise<Species[]> {
  if (species) return species;
  const res = await fetch(`${pokeApiUrl()}/pokemon-species?limit=100000`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`PokeAPI: HTTP ${res.status}`);
  const body = (await res.json()) as { results: { name: string; url: string }[] };
  species = body.results.map((r) => ({
    id: Number(r.url.match(/\/(\d+)\/?$/)?.[1]),
    name: r.name
      .split('-')
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(' '),
  }));
  return species;
}
