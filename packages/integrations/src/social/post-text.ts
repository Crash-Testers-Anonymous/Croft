/** Fills a go-live template and keeps it inside a network's length limit. */

export interface PostVars {
  title: string;
  game: string;
  link: string;
  platforms: string;
}

export const DEFAULT_LIVE_TEMPLATE = '🔴 Live now: {title}\nPlaying: {game}\n{link}';
export const DEFAULT_END_TEMPLATE = 'The stream has ended. Thanks for watching: {title}\n{link}';

/** Stops "@name" in viewer-written text from notifying a Mastodon account. */
export function neutraliseMentions(text: string): string {
  return text.replace(/(^|[^\p{L}\p{N}_/])@(?=[\p{L}\p{N}_])/gu, '$1@\u200b');
}

const PLACEHOLDER = /\{(title|game|link|platforms)\}/g;

/** A line whose placeholders are all empty is dropped, so no "Playing:" with nothing after it. */
export function fillTemplate(template: string, vars: PostVars): string {
  return template
    .replace(/\\n/g, '\n')
    .split('\n')
    .filter((line) => {
      const used = [...line.matchAll(PLACEHOLDER)];
      return used.length === 0 || used.some((m) => vars[m[1] as keyof PostVars] !== '');
    })
    .map((line) => line.replace(PLACEHOLDER, (_, key: keyof PostVars) => vars[key]).trimEnd())
    .join('\n')
    .trim();
}

/** Shortens the title, then the game, until the text fits. The link is never cut. */
export function fitPost(
  template: string,
  vars: PostVars,
  limit: number,
  length: (text: string) => number,
): string {
  const current = { ...vars };
  for (const key of ['title', 'game'] as const) {
    let chars = [...current[key]];
    while (length(fillTemplate(template, current)) > limit && chars.length > 1) {
      const over = length(fillTemplate(template, current)) - limit;
      chars = chars.slice(0, Math.max(1, chars.length - over - 1));
      current[key] = `${chars.join('').trimEnd()}…`;
    }
  }
  const text = fillTemplate(template, current);
  if (length(text) <= limit) return text;
  // The template itself is too long: cut the words, keep the link at the end.
  let head = [...text.replace(current.link, '').trim()];
  const tail = current.link ? `\n${current.link}` : '';
  while (head.length > 0 && length(`${head.join('')}…${tail}`) > limit) head = head.slice(0, -5);
  return `${head.join('')}…${tail}`;
}
