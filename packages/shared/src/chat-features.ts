/**
 * Pure rules shared by the chat features (highlight, Q&A, badges, screen toys, pixel canvas):
 * what a moderation event removes, how viewer input is cleaned and bounded.
 */
import type { Platform, StreamEvent } from './types.js';

export const HIGHLIGHT_TEXT_MAX = 500;
export const QUESTION_TEXT_MAX = 300;

/** What a moderation event takes off the screen. */
export interface ChatRemoval {
  platform: Platform;
  messageId?: string;
  userId?: string;
  all?: true;
}

/** Null when the event removes nothing, or does not say what: a removal is never widened. */
export function chatRemoval(event: StreamEvent): ChatRemoval | null {
  const { platform } = event;
  const data = event.data as { messageId?: unknown; deletedMessageId?: unknown };
  if (event.type === 'chat.clear') return { platform, all: true };
  if (event.type === 'message.delete') {
    const messageId = data.messageId ?? data.deletedMessageId;
    return typeof messageId === 'string' && messageId ? { platform, messageId } : null;
  }
  if (event.type === 'ban' || event.type === 'timeout') {
    return event.source.userId ? { platform, userId: event.source.userId } : null;
  }
  return null;
}

/** Viewer text as it may be stored and shown. */
export function cleanChatText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, max);
}

// --- Pixel canvas ---

export const PIXEL_COLOURS: Record<string, string> = {
  pink: '#38bdf8',
  green: '#fbbf24',
  purple: '#6366f1',
  red: '#ff3b30',
  orange: '#ff9500',
  yellow: '#ffd60a',
  blue: '#0a84ff',
  cyan: '#32d7ff',
  brown: '#8b5a2b',
  white: '#ffffff',
  grey: '#8e8e93',
  black: '#000000',
};

export interface CanvasSize {
  width: number;
  height: number;
}

export interface Pixel {
  x: number;
  y: number;
  colour: string;
}

/** `<x> <y> <colour>`, coordinates counted from 1 at the top left. */
export function parsePixelArgs(args: string[], size: CanvasSize): Pixel | null {
  const [rawX, rawY, rawColour] = args;
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 1 || y < 1 || x > size.width || y > size.height) return null;
  const name = String(rawColour ?? '').toLowerCase();
  const colour = Object.hasOwn(PIXEL_COLOURS, name)
    ? PIXEL_COLOURS[name]
    : /^#[0-9a-f]{6}$/.test(name)
      ? name
      : null;
  return colour ? { x: x - 1, y: y - 1, colour } : null;
}

// --- Screen toys ---

/** Redis key holding a toy's OBS command until an overlay starts the toy. */
export const toyObsKey = (id: string) => `streamtool:toy-obs:${id}`;
/** Longer than a full queue of the longest toys. */
export const TOY_OBS_TTL_SECONDS = 600;

export const TOYS = [
  'tomatoes',
  'roses',
  'bad-connection',
  'barrel-roll',
  'game-boy',
  'wasted',
] as const;
export type Toy = (typeof TOYS)[number];

export interface ToyParams {
  toy: Toy;
  count: number;
  seconds: number;
  /** Wasted screen heading. */
  title: string;
  /** OBS scene and source, for the barrel roll and the Game Boy camera. */
  sceneName: string;
  sourceName: string;
}

const bounded = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
};

export function parseToyParams(params: Record<string, unknown>): ToyParams | null {
  const toy = TOYS.find((t) => t === params.toy);
  if (!toy) return null;
  return {
    toy,
    count: bounded(params.count, 12, 1, 50),
    seconds: bounded(params.seconds, 6, 2, 30),
    title: cleanChatText(params.title, 40) || 'WASTED',
    sceneName: cleanChatText(params.sceneName, 200),
    sourceName: cleanChatText(params.sourceName, 200),
  };
}
