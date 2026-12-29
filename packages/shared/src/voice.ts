/** Voice triggers: which words of a list are in what the streamer said. */

/**
 * - `anywhere`: the letters in a row, across words too: "iS AND" has "sand".
 * - `word`: whole words.
 * - `exact`: nothing else was said.
 */
export const VOICE_MODES = ['anywhere', 'word', 'exact'] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];

export interface VoiceWord {
  /** What the action gets as {word}. */
  value: string;
  /** What to listen for. */
  forms: string[];
}

export const VOICE_WORDS_MAX = 2000;
const FORM_MAX = 100;

/** Plain letters and digits, one space between words. */
const plain = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** One word a line: `sand`, or `oak_log = oak log, wood` for what is passed on and what is said. */
export function parseWords(text: string): VoiceWord[] {
  const found = new Map<string, VoiceWord>();
  for (const line of text.split('\n')) {
    const [left, ...rest] = line.split('=');
    const value = left.trim().slice(0, FORM_MAX);
    const forms = (rest.length > 0 ? rest.join('=').split(',') : [value])
      .map((form) => form.trim().slice(0, FORM_MAX))
      .filter((form) => plain(form));
    if (value && forms.length > 0 && !found.has(value)) found.set(value, { value, forms });
    if (found.size === VOICE_WORDS_MAX) break;
  }
  return [...found.values()];
}

export const formatWords = (words: VoiceWord[]): string =>
  words
    .map(({ value, forms }) =>
      forms.length === 1 && forms[0] === value ? value : `${value} = ${forms.join(', ')}`,
    )
    .join('\n');

/** The values found, each once, in the order they were said. Longer words come first and keep
 * their letters, so "sandstone" is not also "sand". */
export function findWords(
  said: string,
  trigger: { mode: VoiceMode; words: VoiceWord[]; exceptions: string[] },
): string[] {
  const { mode } = trigger;
  const shape = (text: string) =>
    mode === 'anywhere' ? plain(text).replaceAll(' ', '') : ` ${plain(text)} `;
  const text = shape(said);
  const wanted = [
    ...trigger.exceptions.map((form) => ({ form: shape(form), value: null })),
    ...trigger.words.flatMap(({ value, forms }) =>
      forms.map((form) => ({ form: shape(form), value })),
    ),
  ].filter(({ form }) => form.trim());
  if (mode === 'exact') {
    const hit = wanted.find(({ form }) => form === text);
    return hit?.value ? [hit.value] : [];
  }
  wanted.sort((a, b) => b.form.length - a.form.length);

  const taken = new Array<boolean>(text.length).fill(false);
  const hits: { at: number; value: string }[] = [];
  for (const { form, value } of wanted) {
    // The spaces around a whole word are shared with its neighbours.
    const edge = mode === 'word' ? 1 : 0;
    for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
      const [from, to] = [at + edge, at + form.length - edge];
      if (taken.slice(from, to).includes(true)) continue;
      taken.fill(true, from, to);
      if (value !== null) hits.push({ at, value });
    }
  }
  hits.sort((a, b) => a.at - b.at);
  return [...new Set(hits.map((hit) => hit.value))];
}

/** `{word}` and `{said}` in the parameters of a step. Any other braces stay as typed. */
export function withHeard<T>(params: T, heard: { word: string; said: string }): T {
  if (typeof params === 'string') {
    return params.replace(/\{(word|said)\}/g, (_all, key: 'word' | 'said') => heard[key]) as T;
  }
  if (Array.isArray(params)) return params.map((p) => withHeard(p, heard)) as T;
  if (params && typeof params === 'object') {
    return Object.fromEntries(
      Object.entries(params).map(([key, value]) => [key, withHeard(value, heard)]),
    ) as T;
  }
  return params;
}
