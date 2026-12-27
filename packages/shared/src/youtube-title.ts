/**
 * YouTube title rules, shared by the YouTube service and the dashboard's preview (STREAM-70).
 */
export const YOUTUBE_TITLE_MAX = 100;
export const VERTICAL_AFFIX_MAX = 40;
export const DEFAULT_VERTICAL_SUFFIX = ' [Shorts]';

export interface VerticalTitleOptions {
  /** A title typed for the vertical stream: used as it is, without prefix or suffix. */
  own?: string;
  prefix?: string;
  suffix?: string;
}

const clean = (text: string) => text.replace(/[<>]/g, '');
const cut = (text: string, length: number) => [...text].slice(0, length).join('');

/** YouTube titles: at most 100 characters and no angle brackets. */
export function youtubeTitle(title: string): string {
  return cut(clean(title).trim(), YOUTUBE_TITLE_MAX);
}

export function verticalYoutubeTitle(main: string, options: VerticalTitleOptions = {}): string {
  const own = youtubeTitle(options.own ?? '');
  if (own) return own;
  const prefix = cut(clean(options.prefix ?? ''), VERTICAL_AFFIX_MAX);
  const suffix = cut(clean(options.suffix ?? DEFAULT_VERTICAL_SUFFIX), VERTICAL_AFFIX_MAX);
  // Taken off first, so they are never there twice and never the part that gets cut.
  let text = youtubeTitle(main);
  if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length);
  if (suffix && text.endsWith(suffix)) text = text.slice(0, -suffix.length);
  const room = YOUTUBE_TITLE_MAX - [...prefix].length - [...suffix].length;
  return youtubeTitle(`${prefix}${cut(text, room).trimEnd()}${suffix}`);
}
