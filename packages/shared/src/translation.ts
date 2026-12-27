/** Caption and chat-translation settings (table speech_config), shared by core, ai and dashboard. */

export interface SpeechSettings {
  /** Language spoken on stream as a two-letter code, '' to let the speech model detect it. */
  spokenLanguage: string;
  /** Second caption line, '' for none. */
  captionTranslateTo: string;
  /** Language foreign chat is translated into. */
  chatTranslateTo: string;
  /** Translate foreign chat messages without being asked. */
  autoTranslate: boolean;
  /** Where automatic translations go. */
  autoOutput: 'overlay' | 'chat' | 'both';
  /** Ceiling on automatic translations, so a busy chat cannot swamp the local model. */
  autoPerMinute: number;
  /** Model used for translation, '' for the ai service's default. */
  model: string;
}

export const DEFAULT_SPEECH_SETTINGS: SpeechSettings = {
  spokenLanguage: '',
  captionTranslateTo: '',
  chatTranslateTo: 'en',
  autoTranslate: false,
  autoOutput: 'overlay',
  autoPerMinute: 10,
  model: '',
};

export const LANGUAGES: Record<string, string> = {
  ar: 'Arabic',
  zh: 'Chinese',
  nl: 'Dutch',
  en: 'English',
  fr: 'French',
  de: 'German',
  hi: 'Hindi',
  id: 'Indonesian',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  pl: 'Polish',
  pt: 'Portuguese',
  ru: 'Russian',
  es: 'Spanish',
  sv: 'Swedish',
  th: 'Thai',
  tr: 'Turkish',
  uk: 'Ukrainian',
  vi: 'Vietnamese',
};

export const TRANSLATE_TEXT_MAX = 300;
/** Marks the bot's own translations, so they are never translated again. */
export const TRANSLATION_MARK = '🌐';

export function normaliseSpeechSettings(input: unknown): SpeechSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_SPEECH_SETTINGS;
  const lang = (value: unknown, fallback: string, allowNone: boolean) =>
    typeof value === 'string' && (Object.hasOwn(LANGUAGES, value) || (allowNone && value === ''))
      ? value
      : fallback;
  const perMinute = Math.floor(Number(raw.autoPerMinute));
  return {
    spokenLanguage: lang(raw.spokenLanguage, d.spokenLanguage, true),
    captionTranslateTo: lang(raw.captionTranslateTo, d.captionTranslateTo, true),
    chatTranslateTo: lang(raw.chatTranslateTo, d.chatTranslateTo, false),
    autoTranslate: raw.autoTranslate === true,
    autoOutput: raw.autoOutput === 'chat' || raw.autoOutput === 'both' ? raw.autoOutput : 'overlay',
    autoPerMinute: perMinute >= 1 && perMinute <= 60 ? perMinute : d.autoPerMinute,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 100) : d.model,
  };
}

/** Cheap filter before asking a model: something with at least two words' worth of letters. */
export function worthTranslating(text: string): boolean {
  const t = text.trim();
  if (!t || t.startsWith('!') || t.startsWith('/') || t.startsWith(TRANSLATION_MARK)) return false;
  if (/\bhttps?:\/\/|\bwww\./i.test(t)) return false;
  const letters = t.match(/\p{L}/gu)?.length ?? 0;
  // Scripts without spaces (Japanese, Chinese, Thai) say a sentence in a handful of characters.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(t)) {
    return letters >= 3;
  }
  return letters >= 6 && /\p{L}\s+\p{L}/u.test(t);
}

/** `!translate [to:es|spanish] text`. A bare two-letter word is text ("de nada"), not a language. */
export function parseTranslateArgs(args: string[]): { to?: string; text: string } {
  const [first = '', ...rest] = args;
  const word = first.toLowerCase();
  const code = word.startsWith('to:')
    ? word.slice(3)
    : Object.keys(LANGUAGES).find((c) => LANGUAGES[c].toLowerCase() === word);
  if (code && Object.hasOwn(LANGUAGES, code)) return { to: code, text: rest.join(' ').trim() };
  return { text: args.join(' ').trim() };
}

/** Model output that will be shown or spoken in the bot's name: one line, no chat commands. */
export function cleanTranslation(text: string, max = TRANSLATE_TEXT_MAX): string {
  return (
    text
      .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .replace(/^["“](.*)["”]$/, '$1')
      .replace(/^[/.!\\\s]+/, '')
      .slice(0, max)
      .trim()
  );
}

/** A caption or its translation older than this is not worth showing any more. */
export const CAPTION_MAX_AGE_MS = 6_000;

/** The link guard for anything the bot would post in its own name. */
export function hasLink(text: string): boolean {
  return /\bhttps?:\/\/\S+|\bwww\.\S+/i.test(text);
}
