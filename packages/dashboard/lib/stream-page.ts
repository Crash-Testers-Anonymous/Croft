import { VERTICAL_AFFIX_MAX } from '@streamtool/shared/youtube-title';

/** Pure logic of the Stream page: reading its forms and wording its status rows. */

export const TITLE_PLATFORMS = [
  { id: 'twitch', label: 'Twitch' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'kick', label: 'Kick' },
  { id: 'tiktok', label: 'TikTok' },
] as const;

/** Whether there is, or may be, a vertical YouTube broadcast to name: the saved stream settings. */
export function verticalPossible(config: Record<string, unknown>): boolean {
  const made = config.youtubeCroftBroadcasts as { vertical: boolean }[] | undefined;
  return Boolean(
    config.youtubeCreateVertical === true ||
      config.youtubeVerticalStreamId ||
      config.youtubeShortsBroadcastId ||
      made?.some((b) => b.vertical),
  );
}

export interface TitleBody {
  title: string;
  verticalTitle?: string;
  createIfNone?: boolean;
  createVertical?: boolean;
  startAt?: string;
  privacy?: string;
  broadcastId?: string;
}

/** `youtube` = the form showed the YouTube choices, so an unticked box means "no". */
export function parseTitleForm(formData: FormData, now = Date.now()): TitleBody {
  const title = String(formData.get('title') ?? '').trim();
  if (!title) throw new Error('Title is required.');
  const game = String(formData.get('game') ?? '').trim();
  const everywhere = { title, ...(game ? { game } : {}) };
  if (formData.get('youtube') !== '1') return everywhere;
  const startAt = String(formData.get('startAt') ?? '');
  if (startAt && !(Date.parse(startAt) > now - 60_000)) {
    throw new Error('The start time must be in the future.');
  }
  const verticalTitle = String(formData.get('verticalTitle') ?? '').trim();
  return {
    ...everywhere,
    ...(verticalTitle ? { verticalTitle } : {}),
    createIfNone: formData.get('createIfNone') === 'on',
    createVertical: formData.get('createVertical') === 'on',
    privacy: String(formData.get('privacy') || 'public'),
    ...(startAt ? { startAt } : {}),
    ...(formData.get('broadcastId') ? { broadcastId: String(formData.get('broadcastId')) } : {}),
  };
}

/** Saved with its spaces; empty is a choice, a missing field leaves the default. */
function affix<K extends string>(
  formData: FormData,
  field: string,
  key: K,
): Partial<Record<K, string>> {
  const value = formData.get(field);
  if (value === null) return {};
  const clean = [...String(value).replace(/[<>]/g, '')].slice(0, VERTICAL_AFFIX_MAX).join('');
  return { [key]: clean } as Partial<Record<K, string>>;
}

export function parseYoutubeSettings(formData: FormData) {
  const privacy = String(formData.get('privacy') ?? 'public');
  return {
    youtubeCreateIfNone: formData.get('createIfNone') === 'on',
    youtubeCreateVertical: formData.get('createVertical') === 'on',
    youtubeMadeForKids: formData.get('madeForKids') === 'on',
    youtubePrivacy: ['public', 'unlisted', 'private'].includes(privacy) ? privacy : 'public',
    youtubeStreamId: String(formData.get('streamId') ?? ''),
    youtubeVerticalStreamId: String(formData.get('verticalStreamId') ?? ''),
    ...affix(formData, 'verticalPrefix', 'youtubeVerticalPrefix'),
    ...affix(formData, 'verticalSuffix', 'youtubeVerticalSuffix'),
  };
}

/** A connector that has not answered after this long is not going to. */
export const NO_ANSWER_MS = 30_000;

export function describeResult(
  row: { status: string; detail: string | null; createdAt: Date } | undefined,
  now = Date.now(),
): { label: string; tone: 'ok' | 'bad' | 'muted'; detail: string } {
  if (!row) return { label: 'not connected', tone: 'muted', detail: '' };
  const detail = row.detail ?? '';
  if (row.status === 'ok') return { label: 'updated', tone: 'ok', detail };
  if (row.status === 'unsupported') return { label: 'not possible', tone: 'bad', detail };
  if (row.status === 'failed') return { label: 'failed', tone: 'bad', detail };
  return now - row.createdAt.getTime() > NO_ANSWER_MS
    ? {
        label: 'no answer',
        tone: 'bad',
        detail: 'The platform service did not answer. Check that it runs and the account works.',
      }
    : { label: 'sending…', tone: 'muted', detail };
}
