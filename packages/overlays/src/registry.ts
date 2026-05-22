import type { EventType } from '@streamtool/shared';

export interface OverlayDef {
  name: string;
  type: 'builtin' | 'user';
  /** Absolute path to the directory this overlay's assets live in — used to resolve sibling asset requests. */
  dir: string;
  /** Absolute path to the HTML file to serve for this overlay. May be outside `dir` (a bare `<name>.html` drop). */
  entry: string;
  /** False for a bare `<name>.html` drop — there's no sibling folder to serve css/js assets from. */
  hasAssets: boolean;
  /** StreamEvent types forwarded to this overlay's WS clients. '*' forwards everything. */
  eventTypes: EventType[] | '*';
}

/**
 * Per-overlay event-type filtering happens here, server-side, so a chatty
 * overlay (chat-box) doesn't waste bandwidth on WS clients that only care
 * about alerts, and vice versa. streamtool.js still exposes `.on(type, cb)`
 * client-side for overlays that want to filter further within their set.
 */
export const BUILTIN_EVENT_TYPES: Record<string, EventType[] | '*'> = {
  'alert-box': [
    'follow',
    'subscribe',
    'subscribe.gift',
    'subscribe.milestone',
    'cheer',
    'superchat',
    'gift',
    'donation',
    'raid',
    'host',
  ],
  'chat-box': ['chat.message', 'chat.command'],
  'media-request': [], // driven entirely by overlay.trigger commands, not StreamEvents
  'heart-rate': ['heartrate.update'],
  'sub-train': [
    'hypetrain.begin',
    'hypetrain.progress',
    'hypetrain.end',
    'hypetrain.cooldown',
    'subscribe',
    'subscribe.gift',
  ],
  'emote-wall': ['chat.message'],
  'tip-cup': ['cheer', 'subscribe', 'subscribe.gift', 'superchat', 'gift', 'donation'],
  custom: '*',
};

export const BUILTIN_OVERLAY_NAMES = Object.keys(BUILTIN_EVENT_TYPES);

export function isBuiltinOverlayName(name: string): boolean {
  return name in BUILTIN_EVENT_TYPES;
}

const NAME_RE = /^[a-zA-Z0-9_-]+$/;

/** Shared by HTTP routing, WS auth, and discovery — an overlay name may never carry path separators or dots. */
export function isSafeOverlayName(name: string): boolean {
  return NAME_RE.test(name);
}
