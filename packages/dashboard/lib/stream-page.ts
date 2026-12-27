/** Pure logic of the Stream page: reading its forms and wording its status rows. */

export const TITLE_PLATFORMS = [
  { id: 'twitch', label: 'Twitch' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'kick', label: 'Kick' },
  { id: 'tiktok', label: 'TikTok' },
] as const;

export interface TitleBody {
  title: string;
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
  if (formData.get('youtube') !== '1') return { title };
  const startAt = String(formData.get('startAt') ?? '');
  if (startAt && !(Date.parse(startAt) > now - 60_000)) {
    throw new Error('The start time must be in the future.');
  }
  return {
    title,
    createIfNone: formData.get('createIfNone') === 'on',
    createVertical: formData.get('createVertical') === 'on',
    privacy: String(formData.get('privacy') || 'public'),
    ...(startAt ? { startAt } : {}),
    ...(formData.get('broadcastId') ? { broadcastId: String(formData.get('broadcastId')) } : {}),
  };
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
